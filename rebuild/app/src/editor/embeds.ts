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

import { EditorSelection, StateEffect, StateField, type Text } from "@codemirror/state";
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

type Edited = { from: number; to: number };
/** Mark a PDF embed's source (or the block a painted one is in) as written by the user. */
const holdPdf = StateEffect.define<Edited>();
/** The user asked to see the PDFs written in this range: they no longer wait. */
const releasePdf = StateEffect.define<Edited>();

const touches = (marks: readonly Edited[], from: number, to: number) =>
  // A deletion leaves an empty mark; it counts on either edge of what it touches.
  marks.some((m) => (m.from === m.to ? from <= m.from && m.from <= to : m.from < to && m.to > from));

function tidy(marks: Edited[]): Edited[] {
  const spans = marks.filter((m) => m.from < m.to).sort((a, b) => a.from - b.from);
  const out: Edited[] = [];
  for (const m of spans) {
    const last = out[out.length - 1];
    if (last && m.from <= last.to) last.to = Math.max(last.to, m.to);
    else out.push({ ...m });
  }
  const points = [...new Set(marks.filter((m) => m.from === m.to).map((m) => m.from))].filter((p) => !out.some((m) => m.from < p && p < m.to));
  return [...out, ...points.map((p) => ({ from: p, to: p }))];
}

/**
 * Where the user has changed the note's text this session: every change but one from outside the
 * app (`external`, a file changed on disk), in any pane (a change copied into another pane of the
 * same note counts there too) and in any mode, mapped through later changes. Kept until the user
 * asks to see the PDFs there. A PDF embed whose source (or block) touches it waits for that click.
 */
export const editedText = StateField.define<readonly Edited[]>({
  create: () => [],
  update(marks, tr) {
    let next = marks as Edited[];
    if (tr.docChanged) {
      const outside = tr.isUserEvent("external");
      next = marks.flatMap((m) => {
        if (outside && tr.changes.touchesRange(m.from, m.to)) return [];
        if (m.from === m.to) {
          const at = tr.changes.mapPos(m.from, 1);
          return [{ from: at, to: at }];
        }
        // Ends map inward, so text written over a marked span is marked by its own change only.
        const from = tr.changes.mapPos(m.from, 1), to = tr.changes.mapPos(m.to, -1);
        return from < to ? [{ from, to }] : [];
      });
      if (!outside) tr.changes.iterChangedRanges((_fa, _ta, from, to) => void next.push({ from, to }));
    }
    for (const e of tr.effects) {
      if (e.is(holdPdf)) next = [...next, e.value];
      else if (e.is(releasePdf)) next = next.filter((m) => !(m.from <= e.value.to && m.to >= e.value.from));
    }
    return next === marks ? marks : tidy(next);
  },
});

/** Whether the update a view is drawing changed its text from inside the app (see `editedText`). */
const drawingEdit = new WeakMap<EditorView, boolean>();
const editWatch = ViewPlugin.fromClass(
  class {
    constructor(view: EditorView) {
      drawingEdit.set(view, false);
    }
    update(u: ViewUpdate) {
      drawingEdit.set(u.view, u.transactions.some((tr) => tr.docChanged && !tr.isUserEvent("external")));
    }
  },
);

/** For every note editor, whatever its mode: see `PdfWidget`. */
export const pdfStartGate = [editedText, editWatch];

/**
 * Where a PDF embed's DOM stands for in `view`'s note: its own source when the editor drew it, or
 * the whole block it is painted in (a table cell, a callout). Null when it is not in `view`'s
 * text (a page preview).
 */
function sourceOf(view: EditorView, dom: HTMLElement, length: number): Edited | null {
  if (!dom.isConnected || !view.contentDOM.contains(dom)) return null;
  // The editor marks each widget it draws as not editable; a painted one sits inside one of those.
  const owner = dom.closest<HTMLElement>('[contenteditable="false"]');
  try {
    if (!owner || owner === dom) {
      const at = view.posAtDOM(dom);
      return { from: at, to: at + length };
    }
    const block = view.lineBlockAt(view.posAtDOM(owner));
    return { from: block.from, to: block.to };
  } catch {
    return { from: 0, to: view.state.doc.length };
  }
}

/**
 * A PDF embed: the same unsandboxed blob iframe as the PDF view. No iframe until the bytes succeed.
 * Chromium's viewer (WebView2's too) opens a modal dialog for a file it cannot read or that asks for
 * a password, and the dialog takes the keyboard focus. Nothing short of reading the file as the
 * viewer does tells which files those are, so the viewer starts on its own only for an embed the
 * user has not written: one in the note as it was opened (or as it changed on disk). An embed drawn
 * by an update that changed the text, or whose source (or the block it is painted in) the user has
 * changed, waits at its size for a click on "Show PDF". The choice is made from the note's text, so
 * it is the same in every pane of the note, however long the file takes to read, and on a redraw.
 */
export class PdfWidget extends DrawnWidget {
  constructor(
    readonly path: string | null,
    readonly src: string,
    readonly srcAt: number,
    readonly size: EmbedSize,
    readonly length: number,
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
    const wait = () => {
      const ask = h("button", { class: "pdf-embed-show", type: "button" }, "Show PDF");
      ask.addEventListener("click", () => {
        const source = sourceOf(view, dom, this.length);
        if (source) view.dispatch({ effects: releasePdf.of(source) });
        load();
      });
      const box = h("span", { class: "pdf-embed-hold" }, h("span", { class: "pdf-embed-name" }, fileName(path)), ask);
      box.style.maxWidth = frame.style.maxWidth;
      box.style.height = frame.style.height;
      dom.replaceChildren(box, actions);
    };
    // Drawn by an update that changed the text: it waits. Decided now, for this update.
    const edit = drawingEdit.get(view) === true;
    // Where it is in the note is known once the editor has put it in place, before it is painted.
    queueMicrotask(() => {
      if (gone) return;
      const source = sourceOf(view, dom, this.length);
      const marks = view.state.field(editedText, false);
      if (!edit && !(source && marks && touches(marks, source.from, source.to))) return load();
      // Kept with the text, so a redraw of this embed waits too.
      if (source && marks && !touches(marks, source.from, source.to)) view.dispatch({ effects: holdPdf.of(source) });
      wait();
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
