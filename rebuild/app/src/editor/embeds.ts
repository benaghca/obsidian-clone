// ![[embeds]] as Obsidian draws them (observed in Obsidian 1.14.4). An image
// in the vault (![[pic.png|200]], ![alt](pics/a.png)) shows inline at its
// size, and stays an image while the caret passes it: its "Edit this block"
// button shows the source, with the link's path selected. A note
// (![[Note]], ![[Note#Heading]], ![[Note#^block]]) shows its text, rendered
// as Reading view renders it (render.ts), under a thin accent bar with an
// "Open link" button. A missing file shows a grey box saying so.
//
// Files are read through the app's EmbedHost when an embed is first drawn,
// never per keystroke; an embed redraws when its file changes. A note
// already being drawn further out (a note embedding itself, A ↔ B), or five
// embeds deep, shows as a small file chip instead. A base (a ```base block,
// or ![[X.base]] / ![[X.base#View]]) is drawn by the app (bases/embed.ts),
// with `this` as the note it is in.

import { EditorSelection, type EditorState, StateEffect, StateField, type Text, type Transaction } from "@codemirror/state";
import { type EditorView, type ViewUpdate, ViewPlugin, type WidgetType } from "@codemirror/view";
import { MEDIA_PLAY_FAIL, mediaFailText } from "../media";
import { dragPointer, h } from "../shell/dom";
import { icon } from "../shell/icons";
import { fileName, noteName } from "../paths";
import { splitFrontmatter } from "./frontmatter";
import { type BaseEmbed, editorHost } from "./host";
import { codeFenceMask, headingLabel, headingTarget } from "./headings";
import { zoomImage } from "./imageZoom";
import { DrawnWidget, editAt, editButton, isLinkEvent, onDestroy, readingMode, release, render, widgetAction } from "./render";

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const MAX_DEPTH = 5;

export interface EmbedSize {
  alt: string;
  width?: number;
  height?: number;
}

/** "200", "200x100", "caption|200": the size Obsidian reads after the last "|" (an image's alias or alt text). */
const SIZED = /^(?:([\s\S]*)\|)?\s*(\d+)(?:x(\d+))?\s*$/;
export function embedSize(text: string): EmbedSize {
  const m = SIZED.exec(text);
  return m ? { alt: m[1] ?? "", width: Number(m[2]), height: m[3] ? Number(m[3]) : undefined } : { alt: text };
}

/** "Note#Heading" → ["Note", "Heading"]; no "#" → ["Note", ""]. */
export function splitSubpath(target: string): [string, string] {
  const hash = target.indexOf("#");
  return hash < 0 ? [target.trim(), ""] : [target.slice(0, hash).trim(), target.slice(hash + 1).trim()];
}

/** Some lines of a note, and the line (from 0) they start at. */
export interface NotePart {
  text: string;
  line: number;
}

/**
 * The part of a note an embed's #subpath shows: a heading's section (to the
 * next heading of its level or above), or for "^id" that block. An inline id
 * is the paragraph ending in " ^id", without the id. A standalone id is the
 * block above it; blank lines in between are skipped, and a code fence is
 * the whole fence. Ids inside a code fence are not ids. A standalone id on
 * the first line is an empty block at line 0. Null if there is no such
 * heading or block.
 */
export function embedSection(text: string, sub: string): NotePart | null {
  const lines = text.split("\n");
  if (sub.startsWith("^")) {
    const mark = ` ^${sub.slice(1)}`;
    const fenced = codeFenceMask(lines);
    let at = -1;
    for (let i = 0; i < lines.length; i++) {
      if (fenced.inside[i]) continue;
      if (lines[i].trimEnd().endsWith(mark) || lines[i].trim() === sub) { at = i; break; }
    }
    if (at < 0) return null;
    const inPara = (i: number) => !fenced.inside[i] && !!lines[i].trim() && !/^#{1,6}\s/.test(lines[i]);
    let a = at;
    let b = at;
    if (lines[at].trim() === sub) {
      b--;
      while (b >= 0 && !lines[b].trim()) b--;
      // Line 1 has no block above it, but the id is still there.
      if (b < 0) return at === 0 ? { text: "", line: 0 } : null;
      a = b;
      if (fenced.inside[a]) a = fenced.start[a];
      else while (a > 0 && inPara(a - 1)) a--;
    } else {
      while (a > 0 && inPara(a - 1)) a--;
      while (b + 1 < lines.length && inPara(b + 1)) b++;
      lines[at] = lines[at].trimEnd().slice(0, -mark.length);
    }
    return { text: lines.slice(a, b + 1).join("\n"), line: a };
  }
  const want = headingTarget(sub.split("#").pop()!).toLowerCase();
  let start = -1;
  let level = 0;
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
    const m = fence ? null : /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(lines[i]);
    if (!m) continue;
    if (start < 0 && headingTarget(headingLabel(lines[i])).toLowerCase() === want) {
      start = i;
      level = m[1].length;
    } else if (start >= 0 && m[1].length <= level) return { text: lines.slice(start, i).join("\n").trimEnd(), line: start };
  }
  return start < 0 ? null : { text: lines.slice(start).join("\n").trimEnd(), line: start };
}

/** What an embed of a note shows (#subpath: its section), without the frontmatter. */
export function embedPart(text: string, sub: string): NotePart | null {
  const fm = splitFrontmatter(text);
  const skip = fm ? fm.close + 1 : 0;
  const body = { text: fm ? text.split("\n").slice(skip).join("\n") : text, line: 0 };
  const part = sub ? embedSection(body.text, sub) : body;
  return part && { text: part.text, line: part.line + skip };
}

/**
 * Whether an embed of `path` shows only a chip: it is the note on screen
 * (`top`) or one it is drawn inside of, or it is five embeds deep. `chain`
 * lists notes already drawn and does not include this embed, so a chain of
 * four is the fifth nested embed.
 */
export const embedStopped = (path: string, top: string | null, chain: readonly string[]) =>
  chain.length + 1 >= MAX_DEPTH || path === top || chain.includes(path);


/** "Edit this block" on an image: its source shows, path selected, until the selection moves. */
export const editEmbed = StateEffect.define<number>();
export const editingEmbed = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(editEmbed)) return e.value;
    return tr.docChanged || tr.selection ? null : value;
  },
});

/**
 * What a resized image's alt text or alias becomes, `width` wide, as
 * Obsidian writes it: the size replaced ("caption|200" → "caption|358",
 * "100x30" → "358"), or added ("alt" → "alt|358", "" → "358"); null is a
 * wiki embed without an alias, which gets "|358".
 */
export function resizedSize(text: string | null, width: number): string {
  if (text === null) return `|${width}`;
  const m = SIZED.exec(text);
  const caption = m ? m[1] : text || undefined;
  return caption === undefined ? `${width}` : `${caption}|${width}`;
}

/**
 * "Reset size" on an image's embed text (`sizeAt`, `sizeText`: its alt text
 * or alias, as ImageWidget has them): the change that drops the size, as
 * Obsidian writes it ("![[a.png|200]]" → "![[a.png]]", "![alt|150](a.png)"
 * → "![alt](a.png)", "![150](a.png)" → "![](a.png)"); null: it has none.
 */
export function resetSize(embed: string, sizeAt: number, sizeText: string | null): { from: number; to: number; insert: string } | null {
  const m = sizeText === null ? null : SIZED.exec(sizeText);
  if (!m) return null;
  const caption = m[1] ?? "";
  // A wiki embed's "|" goes with its size when nothing is left.
  const from = !caption && embed[sizeAt - 1] === "|" ? sizeAt - 1 : sizeAt;
  return { from, to: sizeAt + sizeText!.length, insert: caption };
}

const missingBox = (text: string, onclick?: () => void) =>
  h("span", { class: `internal-embed file-embed mod-empty${onclick ? " is-clickable" : ""}`, onclick }, text);

export class ImageWidget extends DrawnWidget {
  constructor(
    readonly path: string | null,
    /** The link as written, and where its path is from the embed's start (for "Edit this block"). */
    readonly src: string,
    readonly srcAt: number,
    readonly size: EmbedSize,
    /** Where the alt text or alias is from the embed's start, and what it says (null: none; a resize adds one there). */
    readonly sizeAt: number,
    readonly sizeText: string | null,
    /** The embed's length in the note. */
    readonly length: number,
  ) {
    super();
  }
  toDOM(view: EditorView) {
    const editor = view.state.facet(editorHost);
    const host = editor?.embeds;
    const { path, size } = this;
    if (!path || !host) return missingBox(`“${this.src}” could not be found.`);
    const img = h("img", { alt: size.alt || fileName(path) });
    img.decoding = "async";
    if (size.width) img.width = size.width;
    if (size.height) img.height = size.height;
    const zoom = widgetAction("Zoom in", "zoom-in");
    const actions = editButton(zoom);
    const corner = h("div", { class: "image-resize-corner" });
    const dom = h("span", { class: "internal-embed media-embed image-embed" }, img, actions, corner);
    actions.addEventListener("mousedown", (e) => {
      e.preventDefault();
      if (zoom.contains(e.target as Node)) return zoomImage(img, img.alt);
      const at = view.posAtDOM(dom);
      const from = at + this.srcAt;
      view.dispatch({ selection: EditorSelection.range(from, from + this.src.length), effects: editEmbed.of(at) });
      view.focus();
    });
    // Reading view zooms on a click, and on a right-click too (as Obsidian's
    // does); elsewhere a right-click shows the image's menu. In a callout,
    // table or embed the image is part of that block, as in Obsidian: no
    // menu, buttons or resize corner of its own (styles/blocks.css).
    const zoomIn = (e: MouseEvent) => {
      e.preventDefault();
      zoomImage(img, img.alt);
    };
    img.addEventListener("click", (e) => view.state.facet(readingMode) && zoomIn(e));
    dom.addEventListener("contextmenu", (e) => {
      if (view.state.facet(readingMode)) return zoomIn(e);
      if (dom.parentElement?.closest(".cm-callout, .cm-table-widget, .markdown-embed")) return;
      e.preventDefault();
      const from = view.posAtDOM(dom);
      editor?.contextMenu?.(view, { x: e.clientX, y: e.clientY }, from, false, { path, img, from, to: from + this.length, sizeAt: this.sizeAt, sizeText: this.sizeText });
    });
    // Dragging the corner resizes the image as it goes; the size is written on release, one undo step.
    corner.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || view.state.readOnly) return;
      e.preventDefault();
      const start = img.getBoundingClientRect().width;
      let width = this.size.width;
      const resize = (m: PointerEvent) => {
        width = Math.max(16, Math.round(start + m.clientX - e.clientX));
        img.width = width;
        img.removeAttribute("height");
      };
      dragPointer(e, corner, resize, () => {
        if (width === undefined || width === this.size.width) return;
        const at = view.posAtDOM(dom) + this.sizeAt;
        view.dispatch({ changes: { from: at, to: at + (this.sizeText?.length ?? 0), insert: resizedSize(this.sizeText, width) }, userEvent: "input.resize" });
      });
    });
    let held: ReturnType<typeof host.image> | null = null;
    const load = () => {
      held?.release();
      const mine = (held = host.image(path));
      mine.url.then(
        (url) => {
          if (held !== mine) return;
          img.src = url;
          dom.classList.add("is-loaded");
        },
        () => held === mine && dom.replaceChildren(`“${this.src}” could not be loaded.`),
      );
    };
    load();
    const unwatch = host.watch(path, load);
    onDestroy(dom, () => {
      unwatch();
      held?.release();
    });
    return dom;
  }
}

/** An audio or video embed: a player, not a note. Clicks stay on the controls. */
export class MediaWidget extends DrawnWidget {
  constructor(
    readonly kind: "audio" | "video",
    readonly path: string | null,
    readonly src: string,
    readonly srcAt: number,
    readonly size: EmbedSize,
    readonly length: number,
    /** The embed's whole source text, `![[...]]` or `![...](...)`. */
    readonly source = "",
  ) {
    super();
  }
  ignoreEvent() {
    return true;
  }
  toDOM(view: EditorView) {
    const editor = view.state.facet(editorHost);
    const host = editor?.embeds;
    const { path, size, kind } = this;
    if (!path || !host) return missingBox(`“${this.src}” could not be found.`);
    const el = document.createElement(kind);
    el.controls = true;
    el.preload = "metadata";
    if (el instanceof HTMLVideoElement) el.playsInline = true;
    if (size.width) el.style.width = `${size.width}px`;
    if (kind === "video" && size.height && el instanceof HTMLVideoElement) el.height = size.height;
    const actions = editButton();
    const dom = h("span", { class: `internal-embed media-embed is-${kind}` }, el, actions);
    actions.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const at = view.posAtDOM(dom);
      const from = at + this.srcAt;
      view.dispatch({ selection: EditorSelection.range(from, from + this.src.length), effects: editEmbed.of(at) });
      view.focus();
    });
    let held: ReturnType<typeof host.media> | null = null;
    let started = false;
    const fail = (text: string) => {
      if (held) dom.replaceChildren(text);
    };
    const load = () => {
      started = false;
      el.pause();
      el.removeAttribute("src");
      el.load();
      held?.release();
      if (el.parentElement !== dom) dom.replaceChildren(el, actions);
      const mine = (held = host.media(path));
      mine.url.then(
        (url) => {
          if (held !== mine) return;
          started = true;
          el.src = url;
          dom.classList.add("is-loaded");
        },
        (err) => held === mine && fail(mediaFailText(err, kind)),
      );
    };
    el.addEventListener("error", () => {
      if (held && started) fail(MEDIA_PLAY_FAIL);
    });
    load();
    const unwatch = host.watch(path, load);
    onDestroy(dom, () => {
      unwatch();
      el.pause();
      el.removeAttribute("src");
      held?.release();
    });
    return dom;
  }
}

type Span = { from: number; to: number };
/** A PDF embed (its source's span) the user wrote, which waits for "Show PDF". */
const holdPdf = StateEffect.define<Span>();
/** The user asked to see the PDF embed at this span: it no longer waits. */
const releasePdf = StateEffect.define<Span>();

const overlaps = (a: Span, b: Span) => a.from < b.to && a.to > b.from;

// A PDF embed's source on one line: ![[x.pdf]], ![[x.pdf#page=2|300]] (with \| in a table),
// ![alt](x.pdf), ![alt](x.pdf "title") and ![alt](<x y.pdf>).
const PDF_EMBED =
  /!\[\[[^[\]\n]*?\.pdf(?:#[^[\]|\n]*)?(?:\\?\|[^[\]\n]*)?\]\]|!\[[^\]\n]*\]\((?:<[^<>\n]*?\.pdf(?:#[^<>\n]*)?>|[^()\s<>]*?\.pdf(?:#[^()\s<>]*)?)(?:\s+"[^"\n]*")?\)/gi;
/** How far from a change a PDF embed's source is looked for (one is never this long). */
const REACH = 1024;

/** The PDF embeds in `doc` that a change ending up as `from`–`to` wrote or touched. */
function writtenPdfs(doc: Text, from: number, to: number): Span[] {
  const a = Math.max(doc.lineAt(from).from, from - REACH), b = Math.min(doc.lineAt(to).to, to + REACH);
  const text = doc.sliceString(a, b);
  if (!/\.pdf/i.test(text)) return [];
  const out: Span[] = [];
  for (const m of text.matchAll(PDF_EMBED)) {
    const span = { from: a + m.index, to: a + m.index + m[0].length };
    // A deletion (nothing left behind) counts on either edge of the source it touches.
    if (from === to ? span.from <= from && from <= span.to : overlaps(span, { from, to })) out.push(span);
  }
  return out;
}

const tidy = (spans: Span[]) =>
  spans.sort((x, y) => x.from - y.from || x.to - y.to).filter((s, i, all) => i === 0 || s.from !== all[i - 1].from || s.to !== all[i - 1].to);

/**
 * The PDF embeds the user has written in this note that wait for "Show PDF": one entry per embed,
 * its source's span, mapped through later changes. Any change made in the app (not one annotated
 * `external`, a file changed on disk) that writes or touches a PDF embed's source adds it: typing,
 * paste, completion, a deletion on its edge, undo, a command, a table cell's edit, in any mode, in
 * any pane (a change copied into another pane of the note adds it there too). An entry goes when
 * the user shows that embed, when its text is deleted, or when the disk rewrites it. A pane opened
 * on the note later starts with the same entries (`waitingOf`).
 */
export const pdfGate = StateField.define<readonly Span[]>({
  create: () => [],
  update(waiting, tr) {
    let next = waiting as Span[];
    if (tr.docChanged) {
      const outside = tr.isUserEvent("external");
      next = [];
      for (const w of waiting) {
        if (outside && tr.changes.touchesRange(w.from, w.to)) continue;
        const from = tr.changes.mapPos(w.from, 1), to = tr.changes.mapPos(w.to, -1);
        if (from < to) next.push({ from, to });
      }
      if (!outside) tr.changes.iterChangedRanges((_fa, _ta, from, to) => void next.push(...writtenPdfs(tr.newDoc, from, to)));
    }
    for (const e of tr.effects) {
      if (e.is(holdPdf)) next = [...next, e.value];
      else if (e.is(releasePdf)) next = next.filter((w) => !overlaps(w, e.value));
    }
    return next === waiting ? waiting : tidy(next);
  },
});

/** A state's waiting PDF embeds, to start another editor of the note with (`withWaiting`). */
export const waitingOf = (state: EditorState): readonly Span[] => state.field(pdfGate, false) ?? [];
/** Show the PDF embed at `span`: what its "Show PDF" dispatches. */
export const releasePdfAt = (span: Span) => releasePdf.of(span);
/** The gate's effects in a transaction, to copy into the other panes of its note. */
export const gateEffects = (tr: Transaction) => tr.effects.filter((e) => e.is(holdPdf) || e.is(releasePdf));
/** Whether `view` has a PDF embed waiting for "Show PDF". */
export const hasWaitingPdf = (view: EditorView) => waitingOf(view.state).length > 0;
/** Show every PDF embed waiting in `view` (a command: the keyboard's way to them in Live Preview). */
export function showWaitingPdfs(view: EditorView) {
  view.dispatch({ effects: releasePdf.of({ from: 0, to: view.state.doc.length + 1 }) });
  for (const button of view.contentDOM.querySelectorAll<HTMLButtonElement>(".pdf-embed-show")) button.click();
}

/**
 * For each view: whether the update it is drawing changed the text from inside the app, and the
 * PDF embeds it has drawn, mapped through changes (those were in the note before, wherever the
 * caret or the viewport went since).
 */
const drawing = new WeakMap<EditorView, { edit: boolean; drawn: Span[] }>();
const editWatch = ViewPlugin.fromClass(
  class {
    constructor(view: EditorView) {
      drawing.set(view, { edit: false, drawn: [] });
    }
    update(u: ViewUpdate) {
      const mine = drawing.get(u.view)!;
      mine.edit = u.transactions.some((tr) => tr.docChanged && !tr.isUserEvent("external"));
      if (u.docChanged)
        mine.drawn = mine.drawn.flatMap((d) => {
          const from = u.changes.mapPos(d.from, 1), to = u.changes.mapPos(d.to, -1);
          return from < to ? [{ from, to }] : [];
        });
    }
  },
);

/** For every note editor, whatever its mode: see `PdfWidget`. `waiting`: the note's, from another pane. */
export const pdfStartGate = (waiting?: readonly Span[]) => [waiting?.length ? pdfGate.init(() => [...waiting]) : pdfGate, editWatch];

/**
 * Where a PDF embed's DOM is in `view`'s note: `top` when the editor drew it, otherwise painted
 * inside the editor's widget `owner` (a table, a callout). Null when it is not in the note's text
 * (a page preview).
 */
function placeOf(view: EditorView, dom: HTMLElement): { top: boolean; owner: HTMLElement } | null {
  if (!dom.isConnected || !view.contentDOM.contains(dom)) return null;
  // The editor marks each widget it draws as not editable; a painted one sits inside one of those.
  const owner = dom.closest<HTMLElement>('[contenteditable="false"]');
  return { top: !owner || owner === dom, owner: owner ?? dom };
}

/**
 * The span of a PDF embed painted inside a block (a table, a callout): the k-th time its source's
 * text occurs in the block, for the k-th embed of that source drawn there. Null when the two
 * counts differ (one of them is in code, say), and then nothing can be pinned to it.
 */
function paintedSpan(view: EditorView, owner: HTMLElement, dom: HTMLElement, source: string): Span | null {
  const block = view.lineBlockAt(view.posAtDOM(owner));
  const text = view.state.sliceDoc(block.from, block.to);
  const found: number[] = [];
  for (let at = text.indexOf(source); at >= 0 && source; at = text.indexOf(source, at + source.length)) found.push(block.from + at);
  const drawn = [...owner.querySelectorAll<HTMLElement>(".pdf-embed")].filter((el) => el.dataset.pdfSource === source);
  const k = drawn.indexOf(dom);
  return k >= 0 && found.length === drawn.length ? { from: found[k], to: found[k] + source.length } : null;
}

/**
 * A PDF embed: the same unsandboxed blob iframe as the PDF view. No iframe until the bytes succeed.
 * Chromium's viewer (WebView2's too) opens a modal dialog for a file it cannot read or that asks for
 * a password, and the dialog takes the keyboard focus. Nothing short of reading the file as the
 * viewer does tells which files those are, so the viewer starts on its own only for an embed the
 * user has not written. One in the note's `pdfGate`, or one the editor draws for the first time in
 * an update that changed the text (a code fence above it deleted, say), waits at its size for a
 * click on "Show PDF", reading nothing until then. The choice comes from the note's state, so it is
 * the same in every pane of the note, however long the file takes to read, and on a redraw.
 */
export class PdfWidget extends DrawnWidget {
  constructor(
    readonly path: string | null,
    readonly src: string,
    readonly srcAt: number,
    readonly size: EmbedSize,
    readonly length: number,
    /** The embed's whole source text, `![[...]]` or `![...](...)`. */
    readonly source = "",
  ) {
    super();
  }
  ignoreEvent() {
    return true;
  }
  toDOM(view: EditorView) {
    const editor = view.state.facet(editorHost);
    const host = editor?.embeds;
    const { path, size } = this;
    if (!path || !host) return missingBox(`“${this.src}” could not be found.`);
    const frame = document.createElement("iframe");
    frame.title = fileName(path);
    // A |width is the most it takes: never wider than the note (see blocks.css).
    if (size.width) frame.style.maxWidth = `${size.width}px`;
    if (size.height) frame.style.height = `${size.height}px`;
    const actions = editButton();
    const dom = h("span", { class: "internal-embed pdf-embed" }, actions);
    dom.dataset.pdfSource = this.source;
    actions.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const at = view.posAtDOM(dom);
      const from = at + this.srcAt;
      view.dispatch({ selection: EditorSelection.range(from, from + this.src.length), effects: editEmbed.of(at) });
      view.focus();
    });
    let held: ReturnType<typeof host.media> | null = null;
    const fail = (text: string) => {
      if (held) dom.replaceChildren(text);
    };
    let shown = false, gone = false;
    const load = () => {
      shown = true;
      frame.removeAttribute("src");
      frame.remove();
      held?.release();
      const mine = (held = host.media(path));
      mine.url.then(
        (url) => {
          if (held !== mine) return;
          dom.replaceChildren(frame, actions);
          frame.src = url;
          dom.classList.add("is-loaded");
        },
        (err) => held === mine && fail(mediaFailText(err, "pdf")),
      );
    };
    // `span`: this embed's entry in the note's gate, which "Show PDF" removes (only this one).
    const wait = (span: Span | null) => {
      const ask = h("button", { class: "pdf-embed-show", type: "button" }, "Show PDF");
      // The press is the button's: a table or callout it is painted in must not start editing.
      ask.addEventListener("mousedown", (e) => e.stopPropagation());
      ask.addEventListener("click", () => {
        if (span && dom.isConnected) {
          // Where it is now: the note may have changed since it was drawn.
          const place = placeOf(view, dom);
          const now = place?.top ? { from: view.posAtDOM(dom), to: view.posAtDOM(dom) + this.length } : place && paintedSpan(view, place.owner, dom, this.source);
          if (now) view.dispatch({ effects: releasePdf.of(now) });
        }
        load();
      });
      const box = h("span", { class: "pdf-embed-hold" }, h("span", { class: "pdf-embed-name" }, fileName(path)), ask);
      box.style.maxWidth = frame.style.maxWidth;
      box.style.height = frame.style.height;
      dom.replaceChildren(box, actions);
    };
    // Whether the update drawing it changed the text: decided now, for this update.
    const edit = drawing.get(view)?.edit === true;
    // Where it is in the note is known once the editor has put it in place, before it is painted.
    queueMicrotask(() => {
      if (gone) return;
      const place = placeOf(view, dom);
      const waiting = view.state.field(pdfGate, false);
      if (!place || !waiting) return load();
      if (place.top) {
        const span = { from: view.posAtDOM(dom), to: view.posAtDOM(dom) + this.length };
        const seen = drawing.get(view);
        const before = !!seen?.drawn.some((d) => d.from === span.from && d.to === span.to);
        if (seen && !before) seen.drawn.push(span);
        if (waiting.some((w) => overlaps(w, span))) return wait(span);
        // Drawn for the first time by an edit elsewhere: kept with the note, so a redraw waits too.
        if (edit && !before) {
          view.dispatch({ effects: holdPdf.of(span) });
          return wait(span);
        }
        return load();
      }
      const span = paintedSpan(view, place.owner, dom, this.source);
      if (span) return waiting.some((w) => overlaps(w, span)) ? wait(span) : load();
      // Not pinned to one occurrence: it waits if any embed with its text in the block does.
      const block = view.lineBlockAt(view.posAtDOM(place.owner));
      const same = waiting.some((w) => w.from >= block.from && w.to <= block.to && view.state.sliceDoc(w.from, w.to) === this.source);
      return same ? wait(null) : load();
    });
    const unwatch = host.watch(path, () => shown && load());
    onDestroy(dom, () => {
      gone = true;
      unwatch();
      frame.removeAttribute("src");
      held?.release();
    });
    return dom;
  }
}

export class NoteEmbedWidget extends DrawnWidget {
  constructor(
    readonly target: string,
    readonly path: string | null,
    readonly chain: readonly string[],
    readonly preview = false,
  ) {
    super();
  }
  toDOM(view: EditorView) {
    const host = view.state.facet(editorHost);
    const embeds = host?.embeds;
    const [name, sub] = splitSubpath(this.target);
    const { path, chain } = this;
    const open = () => host?.openLink(this.target, false, view);
    // Canvas cards paint this outside a CodeMirror view, so linkAt cannot see the
    // source. Clicks still follow data-href only; this attribute is for hover.
    // A page preview's own root is not an embed: hovering its body must not preview itself.
    const tag = (el: HTMLElement) => { if (!this.preview) el.dataset.embedHref = this.target; return el; };
    if ((!path || !embeds) && !this.preview) return tag(missingBox(`“${name}” is not created yet. Click to create.`, open));
    if (!this.preview && path && embeds && embedStopped(path, embeds.pathOf(view), chain)) {
      return tag(h("span", { class: "internal-embed file-embed is-clickable", onclick: open }, icon("file"), fileName(path)));
    }
    const content = h("div", { class: "markdown-embed-content" });
    const link = h("div", { class: "markdown-embed-link clickable-icon", "aria-label": "Open link", onclick: open }, icon("maximize-2"));
    const dom = tag(h("span", { class: "internal-embed markdown-embed" }, h("div", { class: "markdown-embed-title" }, sub && !this.preview ? "" : noteName(path ?? name)), content, link));
    if (!path || !embeds) {
      content.append(missingBox(`“${name}” is not created yet. Click to create.`, open));
      return dom;
    }
    dom.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || this.preview || chain.length || view.state.readOnly || view.state.facet(readingMode) || isLinkEvent(event)) return;
      if ((event.target as Element).closest("input, button, .markdown-embed-link") || dom.parentElement?.closest(".cm-callout, .cm-table-widget, .markdown-embed")) return;
      event.preventDefault();
      const at = view.posAtDOM(dom);
      const line = view.state.doc.lineAt(at);
      editAt(view, line.from + Math.max(0, line.text.lastIndexOf("![[", at - line.from)) + 3);
    });
    let painted: ReturnType<typeof render> | null = null;
    let gone = false, generation = 0;
    const fill = () => {
      const mine = ++generation;
      void embeds.read(path).then((text) => {
        if (gone || mine !== generation) return;
        if (painted) release(painted);
        content.replaceChildren();
        content.style.paddingBottom = "";
        const shown = embedPart(text, this.preview ? "" : sub);
        if (shown === null) content.append(missingBox(`Unable to find “${sub}” in “${noteName(path)}”.`));
        // Ordinary embeds can tick tasks; page previews remain read-only.
        else {
          painted = render(content, shown.text, view, [...chain, path], this.preview ? undefined : (line) => embeds.toggleTask(path, shown.line + line));
          if (this.preview && sub) {
            const section = embedSection(shown.text, sub);
            const target = section && content.querySelector<HTMLElement>(`[data-line="${section.line + 1}"]`);
            if (target) {
              // A deep heading can lead the body even when it is near the note's end.
              if (content.scrollHeight > content.clientHeight) content.style.paddingBottom = `${Math.max(0, content.clientHeight - target.getBoundingClientRect().height - 16)}px`;
              content.scrollTop += target.getBoundingClientRect().top - content.getBoundingClientRect().top - 16;
            }
          }
        }
      }, () => {
        // A stale rejection must not release a newer painting. B4-FIX: let go of the Base this fill drew.
        if (gone || mine !== generation) return;
        if (painted) release(painted);
        painted = null;
        content.replaceChildren(missingBox(`“${name}” is not created yet.`));
      });
    };
    fill();
    const unwatch = embeds.watch(path, fill);
    onDestroy(dom, () => {
      gone = true;
      unwatch();
      if (painted) release(painted);
    });
    return dom;
  }
}

const BASE_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*base[ \t]*$/;

/** True when a line is a base fence the editor draws (backticks or tildes). */
export function hasBaseFence(text: string): boolean {
  return text.split("\n").some((line) => BASE_FENCE.test(line.endsWith("\r") ? line.slice(0, -1) : line));
}
const closingFence = (open: string) => new RegExp(`^ {0,3}${open[0]}{${open.length},}[ \t]*$`);

/** A ```base block's YAML, from its lines (fences included); null when it is another code block. */
export function baseBlockYaml(text: string): string | null {
  const lines = text.split("\n");
  const open = BASE_FENCE.exec(lines[0]);
  if (!open) return null;
  const body = lines.slice(1);
  if (body.length && closingFence(open[1]).test(body[body.length - 1])) body.pop();
  const indent = /^ */.exec(lines[0])![0].length;
  const unindent = new RegExp(`^ {0,${indent}}`);
  return body.map((line) => `${line.replace(unindent, "")}\n`).join("");
}

/** The change that puts `yaml` in place of the YAML of the ```base block starting on the line at `at`; null if there is none there. */
export function baseBlockChange(doc: Text, at: number, yaml: string): { from: number; to: number; insert: string } | null {
  const first = doc.lineAt(at);
  const open = BASE_FENCE.exec(first.text);
  if (!open) return null;
  const indent = /^ */.exec(first.text)![0], unindent = new RegExp(`^ {0,${indent.length}}`);
  const replace = (from: number, to: number, text: string) => {
    const raw = doc.sliceString(from, to).split("\n"), old = raw.map(line => line.replace(unindent, "")), next = text.split("\n");
    // CommonMark permits content indented less than its fence. Keep unchanged
    // lines byte-exact, including blank-line spaces, and use the content's indent
    // for newly inserted YAML rather than blindly adding the fence's indent.
    let spaces = indent.length, a = 0, b = 0;
    for (let i = 0; i < raw.length; i++) if (raw[i].trim()) spaces = Math.min(spaces, raw[i].length - old[i].length);
    while (a < old.length && a < next.length && old[a] === next[a]) a++;
    while (b < old.length - a && b < next.length - a && old[old.length - 1 - b] === next[next.length - 1 - b]) b++;
    const insert = [...raw.slice(0, a), ...next.slice(a, next.length - b).map(line => line ? (line.startsWith(" ") ? indent : " ".repeat(spaces)) + line : ""), ...(b ? raw.slice(-b) : [])].join("\n");
    return { from, to, insert };
  };
  const close = closingFence(open[1]);
  for (let n = first.number + 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (close.test(line.text)) return replace(first.to + 1, line.from, yaml && !yaml.endsWith("\n") ? `${yaml}\n` : yaml);
  }
  // An unclosed block runs to the end of the note.
  const tail = yaml.replace(/\n$/, "");
  return first.to === doc.length ? { from: doc.length, to: doc.length, insert: `\n${tail.replace(/^(?=.)/gm, indent)}` } : replace(first.to + 1, doc.length, tail);
}

const drawnBases = new WeakMap<Element, { update(embed: BaseEmbed): void }>();

/** A base in a note: a ```base block (`yaml`), or a .base file (`path`, linked as `target`, "X.base#View"). */
export class BaseWidget extends DrawnWidget {
  constructor(
    readonly yaml: string | null,
    readonly path: string | null,
    readonly target: string,
    /** The notes it is drawn inside of (embeds.ts): `this` is the innermost, else the note on screen. */
    readonly chain: readonly string[],
  ) {
    super();
  }
  get estimatedHeight() {
    return 300;
  }
  private embed(view: EditorView, dom: HTMLElement): BaseEmbed {
    const nested = this.chain[this.chain.length - 1];
    // B4-FIX: a rename keeps this widget. The note on screen is read when the base evaluates; a nested note stays the host.
    const host = nested ?? (() => view.state.facet(editorHost)?.embeds?.pathOf(view) ?? null);
    if (this.yaml === null) return { path: this.path!, view: splitSubpath(this.target)[1], host };
    // A block drawn inside another embed has no place in this note's text to write to.
    const write = (yaml: string) => {
      const change = !this.chain.length && dom.isConnected ? baseBlockChange(view.state.doc, view.posAtDOM(dom), yaml) : null;
      if (change) view.dispatch({ changes: change, userEvent: "input.base" });
      return !!change;
    };
    return { yaml: this.yaml, host, write };
  }
  toDOM(view: EditorView) {
    const host = view.state.facet(editorHost)?.embeds;
    if (this.yaml === null && !this.path) return missingBox(`“${splitSubpath(this.target)[0]}” could not be found.`);
    if (!host?.base) return missingBox("This base can't be shown here.");
    const dom = h("div", { class: "internal-embed bases-embed" });
    const drawn = host.base(dom, this.embed(view, dom), view);
    if (this.yaml !== null) {
      // "Edit this block": the caret goes to its YAML, and the source shows (blocks.ts).
      const actions = editButton();
      actions.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const line = view.state.doc.lineAt(view.posAtDOM(dom));
        editAt(view, Math.min(line.to + 1, view.state.doc.length));
      });
      dom.append(actions);
    }
    drawnBases.set(dom, drawn);
    onDestroy(dom, () => drawn.destroy());
    return dom;
  }
  /** A block whose YAML changed keeps its DOM (scroll, open menus) and reads the new YAML. */
  updateDOM(dom: HTMLElement, view: EditorView, from: WidgetType) {
    const drawn = drawnBases.get(dom);
    if (!drawn || this.yaml === null || !(from instanceof BaseWidget) || from.yaml === null) return false;
    drawn.update(this.embed(view, dom));
    return true;
  }
}
