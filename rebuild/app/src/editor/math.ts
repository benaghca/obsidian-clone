// Drawing math: KaTeX, loaded the first time a note has a formula to show.
//
// A formula is drawn by a widget (Live Preview, Reading view, canvas cards and
// everything else that paints rendered text). The first formula waits for the
// library: until it arrives the widget shows the TeX as plain text, then
// swaps in the typeset result. After that, drawing is synchronous and cached
// by TeX and mode, so scrolling back to a formula or redrawing a pane costs a
// DOM clone, not another typeset. Nothing is drawn for text outside the
// editor's viewport, because widgets are only built for what is on screen.
//
// A formula KaTeX cannot read never breaks the note: it is drawn as its own
// source, in the error style, with the reason in its tooltip.

import { type EditorView, WidgetType } from "@codemirror/view";
import { h } from "../shell/dom";
import { editorHost } from "./host";
import { DrawnWidget, editAt, readingMode } from "./render";

type Katex = typeof import("katex").default;

const SETTINGS = {
  throwOnError: true,
  strict: "ignore",
  // `\href`, `\url`, `\includegraphics` and friends stay off: a note's text must not reach out.
  trust: false,
  maxSize: 50,
  maxExpand: 1000,
  output: "html",
} as const;

/** TeX longer than this is not handed to the typesetter (a pasted book would freeze the pane). */
const MAX_TEX = 20_000;
const CACHE_SIZE = 400;

let katex: Katex | null = null;
let loading: Promise<void> | null = null;
let failed = false;
const waiting = new Set<() => void>();

/** Load KaTeX, its chemistry add-on and its stylesheet, once. */
export function loadMath(): Promise<void> {
  loading ??= (async () => {
    const [mod] = await Promise.all([import("katex"), import("katex/dist/katex.min.css")]);
    // mhchem adds \ce and \pu to the KaTeX it finds on import.
    await import("katex/contrib/mhchem");
    katex = mod.default;
    for (const redraw of [...waiting]) redraw();
    waiting.clear();
  })().catch((err) => {
    // Remembered: later formulas stay as plain source rather than retrying the import on every draw.
    failed = true;
    for (const redraw of [...waiting]) redraw();
    waiting.clear();
    console.error("Could not load the math renderer", err);
  });
  return loading;
}

/** Whether the library is loaded (drawing is then synchronous). */
export const mathReady = () => katex !== null;

interface Typeset {
  node: HTMLElement;
  error: string | null;
}

const cache = new Map<string, Typeset>();

function typeset(lib: Katex, tex: string, display: boolean): Typeset {
  const key = (display ? "D" : "I") + tex;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const node = document.createElement("span");
  let error: string | null = null;
  if (!tex.trim()) error = "";
  else if (tex.length > MAX_TEX) error = "This formula is too long to draw.";
  else {
    try {
      lib.render(tex, node, { ...SETTINGS, displayMode: display });
    } catch (err) {
      // ParseError messages carry a combining underline marking the spot; the plain text reads better in a tooltip.
      error = (err instanceof Error ? err.message : String(err)).replace(/\u0332/g, "");
      node.replaceChildren();
    }
  }
  const out = { node, error };
  cache.set(key, out);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string);
  return out;
}

/**
 * Put the typeset `tex` into `el`. Before the library is loaded the TeX shows
 * as text and is replaced when it arrives. `quiet` (a preview beside source being edited)
 * draws nothing for a formula that does not read, so half-typed TeX does not flicker.
 */
export function drawMath(el: HTMLElement, tex: string, display: boolean, quiet = false) {
  const lib = katex;
  if (!lib) {
    // Load failed earlier: show the source as it is and keep nothing waiting.
    if (failed) {
      if (!quiet) el.textContent = tex;
      return;
    }
    el.classList.add("is-pending");
    if (!quiet) el.textContent = tex;
    const redraw = () => {
      el.classList.remove("is-pending");
      drawMath(el, tex, display, quiet);
    };
    waiting.add(redraw);
    void loadMath();
    return;
  }
  const { node, error } = typeset(lib, tex, display);
  el.classList.toggle("is-error", error !== null && error !== "");
  if (error === null) {
    el.replaceChildren(...[...node.childNodes].map((child) => child.cloneNode(true)));
    return;
  }
  if (quiet) return el.replaceChildren();
  if (!tex.trim()) {
    el.classList.add("is-empty");
    el.replaceChildren(h("span", { class: "cm-math-empty" }, display ? "Empty math block" : ""));
    return;
  }
  el.replaceChildren(h("span", { class: "cm-math-error", title: error }, tex.trim()));
}

/** An inline formula (or one written `$$like this$$` inside a line); `preview` sits beside the source being edited. */
export class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
    readonly preview = false,
  ) {
    super();
  }
  eq(o: MathWidget) {
    return o.tex === this.tex && o.display === this.display && o.preview === this.preview;
  }
  toDOM() {
    const cls = this.preview ? "cm-math-preview" : "cm-math-inline";
    const el = h("span", { class: `${cls}${this.display ? " is-display" : ""}`, "data-math": "" });
    drawMath(el, this.tex, this.display, this.preview);
    return el;
  }
  // A click puts the caret beside the formula, which shows its source (the preview is not clickable).
  ignoreEvent() {
    return this.preview;
  }
}

/** A block formula, drawn in place of its lines (blocks.ts). `preview`: shown under the source being edited. */
export class MathBlockWidget extends DrawnWidget {
  constructor(
    readonly tex: string,
    readonly preview = false,
  ) {
    super();
  }
  toDOM(view: EditorView) {
    const dom = h("div", { class: `cm-math-block${this.preview ? " is-preview" : ""}`, "data-math": "" });
    drawMath(dom, this.tex, true, this.preview);
    if (this.preview) return dom;
    // Only a block the editor itself draws is editable from here; one drawn inside another (a callout) is that block's click.
    const own = () => dom.parentElement === view.contentDOM;
    dom.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || !own() || view.state.facet(readingMode)) return;
      e.preventDefault();
      const from = view.posAtDOM(dom);
      const line = view.state.doc.lineAt(from);
      editAt(view, Math.min(line.to, from + 2));
    });
    dom.addEventListener("contextmenu", (e) => {
      if (!own()) return;
      e.preventDefault();
      const host = view.state.facet(editorHost);
      host?.contextMenu?.(view, { x: e.clientX, y: e.clientY }, view.posAtDOM(dom), false);
    });
    return dom;
  }
  ignoreEvent() {
    return true;
  }
}
