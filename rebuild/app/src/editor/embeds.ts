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

import { EditorSelection, type EditorState, MapMode, StateEffect, StateField, type Text, type Transaction } from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate, type WidgetType } from "@codemirror/view";
import { DocInput, syntaxTree } from "@codemirror/language";
import { type ChangedRange, NodeType, type SyntaxNodeRef, Tree, TreeBuffer, TreeFragment } from "@lezer/common";
import { isRemoteUrl } from "../links/external";
import { markdownDest } from "../links/internal";
import { canPlayMedia, keepHotkeys, MEDIA_PLAY_FAIL, mediaFailText, mediaKind, NO_PLAYER } from "../media";
import { dragPointer, h } from "../shell/dom";
import { icon } from "../shell/icons";
import { fileName, noteName } from "../paths";
import { createPdfFrame, showPdf } from "../pdfFrame";
import { frontmatterField, splitFrontmatter } from "./frontmatter";
import { type BaseEmbed, editorHost, type EmbedHost } from "./host";
import { codeFenceMask, headingLabel, headingTarget } from "./headings";
import { zoomImage } from "./imageZoom";
import { DrawnWidget, editAt, editButton, isLinkEvent, onDestroy, readingMode, release, render, sourceSpan, widgetAction } from "./render";
import { calloutHeader, calloutParts } from "./calloutText";
import { markdownSyntax } from "./syntax";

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


/** An audio or video element with what it holds. It is in a slot, or waits out of sight for its own to be drawn again. */
interface Player {
  dom: HTMLElement;
  slot: Slot | null;
  stop(): void;
}
/** An embed as drawn, with the player shown in it. */
interface Slot {
  dom: HTMLElement;
  /** What the embed draws from, and its length in the note. */
  key: string;
  length: number;
  player: Player;
  make(): Player;
}
/** Where a playing player's embed is in the note, and what is written there. */
interface Playing {
  key: string;
  at: number;
  source: string;
}
/**
 * The embeds' players that are playing. A recording stopped, and lost its place, once the notes typed under it (or a
 * scroll) took its line out of what CodeMirror draws (S1208 TH). Such a player waits out of sight in the editor for
 * its embed to be drawn again, and goes when it ends, when its embed is taken out or edited, and with the note.
 * The same file can be embedded twice, and CodeMirror gives one embed's DOM to another like it, so after each
 * drawing every playing player is put where its own embed is (review r1).
 */
class Players {
  readonly slots = new Set<Slot>();
  readonly playing = new Map<Player, Playing>();
  constructor(readonly view: EditorView) {}
  /** Whether its embed is still in the note, drawn or not: the same text in a code fence, say, is none (review r2). */
  private there(p: Playing) {
    const { state } = this.view, to = p.at + p.source.length;
    if (p.at < 0 || state.sliceDoc(p.at, to) !== p.source || p.at < (state.field(frontmatterField, false)?.end ?? 0)) return false;
    const tree = syntaxTree(state);
    // Not parsed that far yet: asked again when it is.
    let found = tree.length < to;
    tree.iterate({ from: p.at, to, enter: (n) => { if ((n.name === "WikiLink" || n.name === "Image") && embedFrom(n) === p.at) found = true; } });
    return found;
  }
  private spanOf = (slot: Slot) => sourceSpan(this.view, slot.dom, slot.length);
  add(slot: Slot) {
    this.slots.add(slot);
    // A callout's or a table's text is painted apart from the editor's own drawing.
    if (this.playing.size) queueMicrotask(() => this.settle());
  }
  /** Its embed is no longer drawn. */
  remove(slot: Slot) {
    this.slots.delete(slot);
    const p = this.playing.get(slot.player);
    if (p && this.there(p)) this.wait(slot.player);
    else this.end(slot.player);
  }
  play(player: Player) {
    const span = player.slot && this.spanOf(player.slot);
    if (span) this.playing.set(player, { key: player.slot!.key, at: span.from, source: this.view.state.sliceDoc(span.from, span.to) });
  }
  /** It stopped playing: one that waits is not needed any more. */
  paused(player: Player) {
    if (this.playing.delete(player) && !player.slot) this.end(player);
  }
  private wait(player: Player) {
    player.slot = null;
    player.dom.hidden = true;
    this.view.dom.append(player.dom);
  }
  private end(player: Player) {
    this.playing.delete(player);
    player.dom.remove();
    player.stop();
  }
  private settle() {
    for (const [player, p] of [...this.playing]) {
      const from = player.slot;
      const there = this.there(p);
      const now = from && this.spanOf(from);
      if (there && from && (!now || now.from === p.at)) continue;
      const to = there ? [...this.slots].find((s) => s.key === p.key && this.spanOf(s)?.from === p.at) : undefined;
      if (to) {
        const other = to.player;
        fill(to, player);
        if (from) fill(from, other);
        else if (this.playing.has(other)) this.wait(other);
        else this.end(other);
      } else {
        if (there) this.wait(player);
        else this.end(player);
        if (from) fill(from, from.make());
      }
    }
  }
  update(u: ViewUpdate) {
    if (!u.docChanged && syntaxTree(u.startState) === syntaxTree(u.state)) return;
    for (const [player, p] of [...this.playing]) {
      p.at = p.at < 0 ? -1 : u.changes.mapPos(p.at, 1, MapMode.TrackAfter) ?? -1;
      if (!player.slot && !this.there(p)) this.end(player);
    }
  }
  docViewUpdate() {
    if (this.playing.size) this.settle();
  }
  destroy() {
    for (const player of [...this.playing.keys()]) {
      this.playing.delete(player);
      if (!player.slot) this.end(player);
    }
  }
}
/** Show `player` in `slot`. Moved in one go, a playing one plays on. */
function fill(slot: Slot, player: Player) {
  slot.player = player;
  player.slot = slot;
  player.dom.hidden = false;
  slot.dom.prepend(player.dom);
}
const players = ViewPlugin.fromClass(Players);

/** "Edit this block" on an image: its source shows, path selected, until the selection moves. */
export const editEmbed = StateEffect.define<number>();
export const editingEmbed = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(editEmbed)) return e.value;
    return tr.docChanged || tr.selection ? null : value;
  },
  provide: () => players,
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
  h("span", { class: `internal-embed block-embed file-embed mod-empty${onclick ? " is-clickable" : ""}`, onclick }, text);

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
    if (!canPlayMedia()) return missingBox(`${fileName(path)}: ${NO_PLAYER}`);
    const all = view.plugin(players);
    const actions = editButton();
    const dom = h("span", { class: `internal-embed block-embed media-embed is-${kind}` }, actions);
    actions.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const at = view.posAtDOM(dom);
      const from = at + this.srcAt;
      view.dispatch({ selection: EditorSelection.range(from, from + this.src.length), effects: editEmbed.of(at) });
      view.focus();
    });
    const make = () => mediaPlayer(host, path, kind, size, all);
    const slot: Slot = { dom, key: JSON.stringify(this), length: this.length, player: make(), make };
    fill(slot, slot.player);
    all?.add(slot);
    onDestroy(dom, () => (all ? all.remove(slot) : slot.player.stop()));
    return dom;
  }
}

function mediaPlayer(host: EmbedHost, path: string, kind: "audio" | "video", size: EmbedSize, all: Players | null): Player {
  const el = document.createElement(kind);
  el.controls = true;
  el.preload = "metadata";
  keepHotkeys(el);
  if (el instanceof HTMLVideoElement) el.playsInline = true;
  if (size.width) el.style.width = `${size.width}px`;
  if (size.height && el instanceof HTMLVideoElement) el.height = size.height;
  const dom = h("span", { class: "media-player" }, el);
  let held: ReturnType<EmbedHost["media"]> | null = null;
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
    if (el.parentElement !== dom) dom.replaceChildren(el);
    const mine = (held = host.media(path));
    mine.url.then(
      (url) => {
        if (held !== mine) return;
        started = true;
        el.src = url;
      },
      (err) => held === mine && fail(mediaFailText(err, kind)),
    );
  };
  el.addEventListener("error", () => {
    if (held && started) fail(MEDIA_PLAY_FAIL);
  });
  load();
  const unwatch = host.watch(path, load);
  const player: Player = {
    dom,
    slot: null,
    stop() {
      unwatch();
      el.pause();
      el.removeAttribute("src");
      held?.release();
      held = null;
    },
  };
  el.addEventListener("play", () => all?.play(player));
  el.addEventListener("pause", () => all?.paused(player));
  return player;
}

type Span = { from: number; to: number };
/**
 * A note's PDF gate: `waiting`, the PDF embeds written in the app that wait for "Show PDF"; `shown`,
 * the PDFs a block painted (a table, a callout) that the note's own parse has no embed at, and that
 * the user showed.
 */
export type PdfGate = { readonly waiting: readonly Span[]; readonly shown: readonly Span[] };
const NONE: PdfGate = { waiting: [], shown: [] };
/** The user asked to see the PDF embed at this span: it no longer waits. */
const releasePdf = StateEffect.define<Span>();
/** The user showed the PDF a block painted at this span, one the note's own parse has no embed at. */
const allowPdf = StateEffect.define<Span>();

const overlaps = (a: Span, b: Span) => a.from < b.to && a.to > b.from;
const key = (s: Span) => `${s.from}:${s.to}`;

/**
 * The file a syntax node embeds as a PDF, or null: an Image whose URL is a vault file ending .pdf,
 * or a WikiLink after "!" whose target is. Live Preview draws a `PdfWidget` for exactly these, in
 * the note and in every block it paints (a table, a callout), and the gate below holds exactly these.
 */
export function pdfEmbedFile(node: SyntaxNodeRef, slice: (from: number, to: number) => string): string | null {
  let target: string;
  if (node.name === "Image") {
    const n = node.node, url = n.getChild("URL");
    if (!url || n.getChildren("LinkMark").length < 2) return null;
    target = markdownDest(slice(url.from, url.to));
    if (isRemoteUrl(target)) return null;
  } else if (node.name === "WikiLink" && slice(node.from - 1, node.from) === "!") {
    const t = node.node.getChild("WikiLinkTarget");
    if (!t) return null;
    target = slice(t.from, t.to).trim();
  } else return null;
  if (IMAGE_EXT.test(target)) return null;
  const file = target.split("#")[0];
  return mediaKind(file) === "pdf" ? file : null;
}

/** Where a node `pdfEmbedFile` names starts: a WikiLink's "!" is before it. */
const embedFrom = (node: SyntaxNodeRef) => (node.name === "WikiLink" ? node.from - 1 : node.from);

/** Blocks with no embeds in them: not looked into. */
const NO_EMBEDS = new Set(["FencedCode", "CodeBlock", "HTMLBlock", "InlineCode", "CommentBlock", "Comment", "MathBlock", "InlineMath", "URL"]);

/**
 * A note's PDF embeds, in its own parse (`top`: what the editor draws where it draws the text) and as
 * Live Preview paints it (`paint`: a table or callout is painted from its painter's own parse of its
 * text, so the two can differ there).
 */
type Pdfs = { top: Span[]; paint: Span[] };
/** A note's text parsed as the editor parses it (`markdownSyntax`), and its PDF embeds. Null: no ".pdf" in it. */
type Parsed = ({ tree: Tree } & Pdfs) | null;
const parsed = new WeakMap<Text, Parsed>();
const parser = markdownSyntax.language.parser;

/** Whether `doc` has ".pdf" in it (any case), read a piece at a time. */
function hasPdf(doc: Text): boolean {
  let tail = "";
  for (const it = doc.iter(); !it.next().done; ) {
    const text = tail + it.value;
    if (/\.pdf/i.test(text)) return true;
    tail = text.slice(-3);
  }
  return false;
}

/** Add the PDF embeds of the parse of `text` to `out`, their offsets `map`ped (null: dropped). When `painting` (lines painted as `paintLines` paints them), the tables and callouts in it are read as they paint themselves. */
function fragmentPdfs(text: string, painting: boolean, out: Span[], map: (pos: number) => number | null) {
  if (!/\.pdf/i.test(text)) return;
  const slice = (from: number, to: number) => text.slice(Math.max(0, from), to);
  const lineFrom = (pos: number) => text.lastIndexOf("\n", pos - 1) + 1;
  const lineTo = (pos: number) => (text.indexOf("\n", pos) < 0 ? text.length : text.indexOf("\n", pos));
  const push = (from: number, to: number) => {
    const f = map(from), t = map(to);
    if (f != null && t != null) out.push({ from: f, to: t });
  };
  parser.parse(text).iterate({
    enter: (node) => {
      if (node.name === "Document") return;
      if (painting && node.node.parent?.name === "Document" && paintsItself(node.name, text.slice(lineFrom(node.from), lineTo(node.from)))) {
        const from = lineFrom(node.from);
        paintedPdfs(text.slice(from, lineTo(node.to)), node.name, (pos) => map(from + pos), out);
        return false;
      }
      if (NO_EMBEDS.has(node.name)) return false;
      if (node.name !== "Image" && node.name !== "WikiLink") return;
      if (pdfEmbedFile(node, slice) !== null) push(embedFrom(node), node.to);
      return false;
    },
  });
}

/** Whether a top-level block is drawn as a widget that paints its own text: a table, or a blockquote whose first line is a callout's header (blocks.ts). */
const paintsItself = (name: string, firstLine: string) => name === "Table" || (name === "Blockquote" && calloutHeader(firstLine) !== null);

/**
 * Add the PDFs a table or callout widget paints from its text (`text`, its whole lines) to `out`,
 * `map`ped from offsets into `text`: a table paints its cells from the parse of its text; a callout
 * its title and its body (without "> ") each from their own parse, its body's tables and callouts
 * again from theirs (callouts.ts, tables.ts, render.ts `paintLines`).
 */
function paintedPdfs(text: string, name: string, map: (pos: number) => number | null, out: Span[]) {
  if (name === "Table") return fragmentPdfs(text, false, out, map);
  const { titleAt, title, body, bodyAt } = calloutParts(text);
  if (titleAt >= 0) fragmentPdfs(title, true, out, (pos) => map(titleAt + pos));
  if (body.trim())
    fragmentPdfs(body, true, out, (pos) => {
      const at = bodyAt(pos);
      return at == null ? null : map(at);
    });
}

/** For each piece of a parse (a block, or a group of them), the PDF embeds in it, from its start. A piece a later parse reuses is not looked into again. */
const pieceEmbeds = new WeakMap<Tree | TreeBuffer, Pdfs>();

/** Add the PDF embeds in the pieces of `tree`, which starts at `at` in `doc`, to `out`. */
function embedsOf(tree: Tree, at: number, doc: Text, out: Pdfs) {
  for (let i = 0; i < tree.children.length; i++) {
    const child = tree.children[i], pos = at + tree.positions[i];
    let rel = pieceEmbeds.get(child);
    if (!rel) {
      const found: Pdfs = { top: [], paint: [] };
      if (child instanceof Tree && child.type === NodeType.none) embedsOf(child, pos, doc, found);
      else {
        const piece = child instanceof Tree ? child : new Tree(NodeType.none, [child], [0], child.length);
        const slice = (from: number, to: number) => doc.sliceString(Math.max(0, pos + from), pos + to);
        // Whether the top-level block being looked through paints its own text. Nodes come in order,
        // each inside its block: the first to start past the last block's end starts the next block.
        let own = false, blockEnd = -1;
        piece.iterate({
          enter: (node) => {
            if (node.from >= blockEnd && node.to > node.from) {
              blockEnd = node.to;
              const first = doc.lineAt(pos + node.from);
              own = paintsItself(node.name, first.text);
              if (own) {
                const end = doc.lineAt(pos + node.to).to;
                paintedPdfs(doc.sliceString(first.from, end), node.name, (p) => first.from + p, found.paint);
              }
            }
            if (NO_EMBEDS.has(node.name)) return false;
            if (node.name !== "Image" && node.name !== "WikiLink") return;
            if (pdfEmbedFile(node, slice) !== null) {
              const span = { from: pos + embedFrom(node), to: pos + node.to };
              found.top.push(span);
              if (!own) found.paint.push(span);
            }
            return false;
          },
        });
      }
      rel = { top: found.top.map((e) => ({ from: e.from - pos, to: e.to - pos })), paint: found.paint.map((e) => ({ from: e.from - pos, to: e.to - pos })) };
      pieceEmbeds.set(child, rel);
    }
    for (const e of rel.top) out.top.push({ from: pos + e.from, to: pos + e.to });
    for (const e of rel.paint) out.paint.push({ from: pos + e.from, to: pos + e.to });
  }
}

/**
 * The PDF embeds in `doc`, from its parse. The text is read where it is (never copied out whole),
 * the last parse's tree is reused where the text did not change (`changed`, from `prev`) as the
 * editor reparses, and only the blocks parsed again are looked through. A note with no ".pdf" in it
 * is not parsed: after a text without one, only what a change wrote is looked at; after one with
 * one, the whole text only when a change took a ".pdf" away. Each text is parsed once.
 */
function parseNote(doc: Text, prev?: { doc: Text; parse: Parsed; changed: ChangedRange[] }): Parsed {
  const known = parsed.get(doc);
  if (known !== undefined) return known;
  const near = (text: Text, from: number, to: number) => /\.pdf/i.test(text.sliceString(Math.max(0, from - 3), to + 3));
  const pdf = !prev
    ? hasPdf(doc)
    : prev.parse === null
      ? prev.changed.some((c) => near(doc, c.fromB, c.toB))
      : !prev.changed.some((c) => near(prev.doc, c.fromA, c.toA)) || hasPdf(doc);
  let out: Parsed = null;
  if (pdf) {
    const fragments = prev?.parse ? TreeFragment.applyChanges(TreeFragment.addTree(prev.parse.tree), prev.changed) : undefined;
    const tree = parser.parse(new DocInput(doc), fragments);
    const pdfs: Pdfs = { top: [], paint: [] };
    embedsOf(tree, 0, doc, pdfs);
    out = { tree, ...pdfs };
  }
  parsed.set(doc, out);
  return out;
}

/** A note's PDF embeds in its own parse (`top`) and as Live Preview paints it (`paint`). */
export function notePdfs(doc: Text): Pdfs {
  const p = parseNote(doc);
  return { top: p?.top ?? [], paint: p?.paint ?? [] };
}

/**
 * The PDF embeds the user has written in this note that wait for "Show PDF": one entry per embed,
 * its source's span. After every change the note is parsed as the editor parses it, and an entry
 * is kept only while its span is still a PDF embed there. A change made in the app (not one
 * annotated `external`, a file changed on disk) adds each PDF embed that it touched, or that it
 * made one without touching it (a code fence or a ` taken away, a list marker typed above):
 * typing, paste, completion, undo, a command, a table cell's edit, in any mode, in any pane (a
 * change copied into another pane of the note adds it there too). An entry goes when the user
 * shows that embed, when it is no longer an embed, or when the disk rewrites it. So the entries
 * are never more than the PDF embeds in the note. A pane opened on the note later starts with the
 * same entries (`gateOf`). A table or callout paints from its own parse of its text, which can
 * disagree with the note's (a ` in a callout's title closing on its next line); see `PdfWidget`.
 */
export const pdfGate = StateField.define<PdfGate>({
  create: () => NONE,
  update(gate, tr) {
    let { waiting, shown } = gate;
    if (tr.docChanged) {
      const outside = tr.isUserEvent("external");
      const changed: ChangedRange[] = [];
      tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => void changed.push({ fromA, toA, fromB, toB }));
      const before = outside ? null : parseNote(tr.startState.doc);
      const now = parseNote(tr.newDoc, outside ? undefined : { doc: tr.startState.doc, parse: before, changed });
      const current = new Set([...(now?.top ?? []), ...(now?.paint ?? [])].map(key));
      const next: Span[] = [];
      for (const w of waiting) {
        if (outside && tr.changes.touchesRange(w.from, w.to)) continue;
        const span = { from: tr.changes.mapPos(w.from, 1), to: tr.changes.mapPos(w.to, -1) };
        if (current.has(key(span))) next.push(span);
      }
      if (!outside) {
        // In each way the note is drawn (its own parse, and as tables and callouts paint it): the
        // embeds that were there before, where they are now (one the change rewrote is touched).
        const touched = (e: Span) => changed.some((c) => (c.fromB < c.toB ? overlaps(e, { from: c.fromB, to: c.toB }) : e.from < c.fromB && c.fromB < e.to));
        for (const view of ["top", "paint"] as const) {
          const was = new Set((before?.[view] ?? []).map((e) => key({ from: tr.changes.mapPos(e.from, 1), to: tr.changes.mapPos(e.to, -1) })));
          for (const e of now?.[view] ?? []) if (touched(e) || !was.has(key(e))) next.push(e);
        }
      }
      waiting = tidy(next);
      // A shown painted PDF stays shown until a change touches it.
      if (shown.length) shown = shown.filter((s) => !tr.changes.touchesRange(s.from, s.to)).map((s) => ({ from: tr.changes.mapPos(s.from, 1), to: tr.changes.mapPos(s.to, -1) }));
    }
    for (const e of tr.effects) {
      if (e.is(releasePdf)) waiting = waiting.filter((w) => !overlaps(w, e.value));
      else if (e.is(allowPdf)) shown = tidy([...shown, e.value]);
    }
    return waiting === gate.waiting && shown === gate.shown ? gate : { waiting, shown };
  },
});

function tidy(spans: Span[]) {
  return spans.sort((x, y) => x.from - y.from || x.to - y.to).filter((s, i, all) => i === 0 || s.from !== all[i - 1].from || s.to !== all[i - 1].to);
}

/** A state's waiting PDF embeds. */
export const waitingOf = (state: EditorState): readonly Span[] => state.field(pdfGate, false)?.waiting ?? [];
/** A state's gate, to start another editor of the note with (`pdfStartGate`). */
export const gateOf = (state: EditorState): PdfGate => state.field(pdfGate, false) ?? NONE;
/** Show the PDF embed at `span`: what its "Show PDF" dispatches. */
export const releasePdfAt = (span: Span) => releasePdf.of(span);
/** The gate's effects in a transaction, to copy into the other panes of its note. */
export const gateEffects = (tr: Transaction) => tr.effects.filter((e) => e.is(releasePdf) || e.is(allowPdf));

/**
 * The "Show PDF" buttons of the PDF embeds waiting on screen in `view`: drawn, not hidden (in a
 * folded callout, or by `visibility`), and with something left once every box around them that
 * clips has cut them down. Embeds out of view, scrolled away inside a table, or not drawn at all
 * (Source mode), keep waiting.
 */
function waitingOnScreen(view: EditorView): HTMLButtonElement[] {
  return [...view.contentDOM.querySelectorAll<HTMLButtonElement>(".pdf-embed-hold > .pdf-embed-show")].filter((button) => {
    const box = button.parentElement as HTMLElement;
    if (getComputedStyle(box).visibility !== "visible") return false;
    // Its box, cut down by the window and by every box around it that clips (a table that scrolls
    // sideways, the note's scroller): on screen when something is left.
    let { top, bottom, left, right } = box.getBoundingClientRect();
    for (let el = box.parentElement; el; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const c = el.getBoundingClientRect();
      top = Math.max(top, c.top);
      bottom = Math.min(bottom, c.bottom);
      left = Math.max(left, c.left);
      right = Math.min(right, c.right);
    }
    top = Math.max(top, 0);
    left = Math.max(left, 0);
    bottom = Math.min(bottom, window.innerHeight);
    right = Math.min(right, window.innerWidth);
    return bottom > top && right > left;
  });
}
/** Whether `view` shows a PDF embed waiting for "Show PDF". */
export const hasWaitingPdf = (view: EditorView) => waitingOnScreen(view).length > 0;
/**
 * Show the PDF embeds waiting on screen in `view`, now, as a click on each "Show PDF" does (the
 * keyboard's way to them in Live Preview, where Tab indents). Their viewers start at once; one that
 * cannot read its file opens its dialog, which takes the focus as it does after a click.
 */
export function showWaitingPdfs(view: EditorView) {
  for (const button of waitingOnScreen(view)) button.click();
}

/** For every note editor, whatever its mode: see `PdfWidget`. `from`: the note's gate, from another pane. */
export const pdfStartGate = (from?: PdfGate) => (from && (from.waiting.length || from.shown.length) ? pdfGate.init(() => from) : pdfGate);

/**
 * A PDF embed: the same unsandboxed blob iframe as the PDF view. No iframe until the bytes succeed.
 * Chromium's viewer (WebView2's too) opens a modal dialog for a file it cannot read or that asks for
 * a password, and the dialog takes the keyboard focus. Nothing short of reading the file as the
 * viewer does tells which files those are, so the viewer starts on its own only for an embed the
 * user has not written. One in the note's `pdfGate` waits at its size for a click on "Show PDF",
 * reading nothing until then. It is found there by its source's span in the note: from the editor
 * when the editor draws it, from the painter's own offsets when a table or callout paints it
 * (`sourceSpan`). A painter parses its own text (a callout's title and body apart, without their
 * "> "), which can make a PDF embed where the note's parse makes none, and then nothing says
 * whether the user wrote it: such a PDF waits too, until shown (`shown`, kept until a change
 * touches it). The choice comes from the note's state, so it is the same in every pane of the
 * note, however long the file takes to read, and on a redraw.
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
    const frame = createPdfFrame(fileName(path));
    // A |width is the most it takes: never wider than the note (see blocks.css).
    if (size.width) frame.style.maxWidth = `${size.width}px`;
    if (size.height) frame.style.height = `${size.height}px`;
    const actions = editButton();
    const dom = h("span", { class: "internal-embed block-embed pdf-embed" }, actions);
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
      // Torn down already (the click's own dispatch can redraw the line, and with it this embed):
      // the embed drawn in its place loads, and nothing would release what this one held.
      if (gone) return;
      shown = true;
      frame.removeAttribute("src");
      frame.remove();
      held?.release();
      const mine = (held = host.media(path));
      mine.url.then(
        (url) => {
          if (held !== mine) return;
          dom.replaceChildren(frame, actions);
          showPdf(frame, url);
          dom.classList.add("is-loaded");
        },
        (err) => held === mine && fail(mediaFailText(err, "pdf")),
      );
    };
    const wait = () => {
      const ask = h("button", { class: "pdf-embed-show", type: "button" }, "Show PDF");
      // The press is the button's: a table or callout it is painted in must not start editing.
      ask.addEventListener("mousedown", (e) => e.stopPropagation());
      ask.addEventListener("click", () => {
        // Where it is now (the note may have changed since it was drawn): that entry, and no other, goes.
        const span = sourceSpan(view, dom, this.length);
        if (span) view.dispatch({ effects: span.painted ? [releasePdf.of(span), allowPdf.of(span)] : releasePdf.of(span) });
        load();
      });
      const box = h("span", { class: "pdf-embed-hold" }, h("span", { class: "pdf-embed-name" }, fileName(path)), ask);
      box.style.maxWidth = frame.style.maxWidth;
      box.style.height = frame.style.height;
      dom.replaceChildren(box, actions);
    };
    // Where it is in the note is known once the editor (or its painter) has put it in place, before it is painted.
    queueMicrotask(() => {
      if (gone) return;
      const span = sourceSpan(view, dom, this.length);
      const gate = view.state.field(pdfGate, false);
      if (!span || !gate) return load();
      if (gate.waiting.some((w) => overlaps(w, span))) return wait();
      // Painted by a block at a place where the gate's reading of the painters has no PDF embed (it
      // reads them as they read their text, so this is a safety net): the gate cannot tell whether
      // it was written, so it waits until shown.
      const same = (s: Span) => s.from === span.from && s.to === span.to;
      if (span.painted && !gate.shown.some(same) && !notePdfs(view.state.doc).paint.some(same)) return wait();
      load();
    });
    const unwatch = host.watch(path, () => shown && load());
    onDestroy(dom, () => {
      gone = true;
      unwatch();
      frame.removeAttribute("src");
      // A read still pending sees it is no longer `held`: it neither attaches the frame to this
      // detached box nor hands it a URL that is being revoked.
      held?.release();
      held = null;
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
      return tag(h("span", { class: "internal-embed block-embed file-embed is-clickable", onclick: open }, icon("file"), fileName(path)));
    }
    const content = h("div", { class: "markdown-embed-content" });
    const link = h("div", { class: "markdown-embed-link clickable-icon", "aria-label": "Open link", onclick: open }, icon("maximize-2"));
    const dom = tag(h("span", { class: "internal-embed block-embed markdown-embed" }, h("div", { class: "markdown-embed-title" }, sub && !this.preview ? "" : noteName(path ?? name)), content, link));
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
        content.replaceChildren(missingBox(`“${name || noteName(path)}” is not created yet.`));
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
    const dom = h("div", { class: "internal-embed block-embed bases-embed" });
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
