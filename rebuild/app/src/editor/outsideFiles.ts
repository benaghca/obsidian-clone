// Files from outside the vault (S1208 TE): copied in a file manager and pasted, or dropped on
// the window. WebKitGTK gives the page no files for either, only a `text/uri-list` type it
// cannot read, so both did nothing. The backend names the files and reads those, each once, and no
// others (src-tauri/src/outside.rs); here they become the same File objects the browser would have given.
//
// Tauri takes a drop with a uri-list before the page sees it, and the backend tells the window
// what was dropped (`outside-drop`), and later that the files may be read (`outside-drop-ready`):
// the backend looks at each first, which takes a while on a slow drive. The note and the place are
// held from the drop on. The page's part is to accept the drag (clipboard.ts `dragover`):
// a drag nothing accepts is never dropped.

import { EditorView } from "@codemirror/view";
import { api, type Handed, isTauri } from "../api";
import { safeName, URI_LIST } from "./attachments";
import { editorHost, type Incoming } from "./host";
import { skipped } from "./saveAttachments";

/**
 * The files of a paste or drop, each read when it is asked for, so that a big batch is not all in
 * memory at once. One that can't be read is left out, with a notice that says why.
 */
export async function* readOutside({ grant, paths }: Handed): AsyncGenerator<File> {
  for (const path of paths) {
    const name = safeName(path) ?? path;
    let file: File;
    try {
      file = new File([await api.readOutsideFile(grant, path)], name);
    } catch (err) {
      console.warn("Could not read a file from outside the vault", path, err);
      skipped(name, String(err instanceof Error ? err.message : err));
      continue;
    }
    yield file;
  }
}

/** The files the paste made with native action `at` means (none for a list of web links). */
export const copiedFiles = async (at: number): Promise<AsyncGenerator<File>> => readOutside(await api.clipboardFiles(at));

/** The note editor at a point of the window: the outermost one there that can save attachments. */
function noteAt(x: number, y: number): EditorView | null {
  let found: EditorView | null = null;
  for (let el = document.elementFromPoint(x, y)?.closest<HTMLElement>(".cm-editor"); el; el = el.parentElement?.closest<HTMLElement>(".cm-editor")) {
    const view = EditorView.findFromDOM(el);
    if (view?.state.facet(editorHost)?.saveAttachments) found = view;
  }
  return found;
}

/** A board or a drawing that takes what is dropped on it (S1208 TJ). */
export interface DropTaker {
  /** Whether a drop would be taken now (a read-only board takes none). */
  ready(): boolean;
  files(files: Incoming | Promise<Incoming>, x: number, y: number): void;
  links?(links: string[], x: number, y: number): void;
  /** Text, which is also how a browser on Wayland gives a link: as its address. */
  text?(text: string, x: number, y: number): void;
}
const takers = new WeakMap<Element, DropTaker>();
const webLinks = (items: string[]) => items.filter((item) => /^https?:/i.test(item));

// The webview and native delivery can each omit part of a drop. Pair each component
// with one opposite-source delivery on the same target, preserving repeated filenames.
type Delivery = "page" | "window";
// A new dragover starts another gesture, even at the same point. Also
// distinguish positions when the platform delivers no drag events.
let gesture = 0;
const countedGesture = new WeakSet<Event>();
function nextGesture(event?: Event) {
  if (event) {
    if (countedGesture.has(event)) return;
    countedGesture.add(event);
  }
  gesture++;
}
globalThis.document?.addEventListener?.("dragover", (event) => { nextGesture(event); }, true);
const recent = new WeakMap<DropTaker | EditorView, {
  from: Delivery; keys: string[]; at: number; x: number; y: number; gesture: number;
  /** End of link text this half inserted, so a later file half of the same drop follows it. */
  pos?: number;
}>();

function takeComponents<T>(target: DropTaker | EditorView, from: Delivery, files: T[], name: (file: T) => string, links: string[],
  incoming: (files: T[]) => Incoming | Promise<Incoming>, x: number, y: number) {
  const at = performance.now(), previous = recent.get(target);
  const paired = previous && previous.from !== from && previous.gesture === gesture && at - previous.at < 1000
    && Math.round(previous.x) === Math.round(x) && Math.round(previous.y) === Math.round(y);
  const keys: string[] = [];
  const take = (key: string) => {
    keys.push(key);
    if (!paired) return true;
    const index = previous.keys.indexOf(key);
    if (index < 0) return true;
    previous.keys.splice(index, 1);
    return false;
  };
  const pages = links.filter(take);
  const attachments = files.filter((file) => take(`file:${safeName(name(file))}`));
  const placed = { from, keys, at, x, y, gesture, pos: undefined as number | undefined };
  if (paired) recent.delete(target);
  else recent.set(target, placed);
  if (!pages.length && !attachments.length) return;
  if ("ready" in target) {
    if (pages.length) target.links?.(pages, x, y);
    if (attachments.length) target.files(incoming(attachments), x, links.length && target.links ? y + 160 : y);
    return;
  }
  // The page can insert a plain URL before the native half names the file. That file follows the URL.
  let pos = paired && previous && !pages.length && previous.pos !== undefined ? previous.pos : target.posAtCoords({ x, y }, false);
  target.focus();
  if (pages.length) {
    const insert = pages.join("\n");
    target.dispatch({ changes: { from: pos, insert }, selection: { anchor: pos + insert.length }, userEvent: "input.drop", scrollIntoView: true });
    pos += insert.length;
    placed.pos = pos;
  }
  if (attachments.length) void target.state.facet(editorHost)?.saveAttachments?.(target, incoming(attachments), pos, true);
}

const noteLinks = (items: string[]) => items.filter((item) => /^(?:https?|mailto):/i.test(item));

export function dropInNote(view: EditorView, data: DataTransfer, x: number, y: number): boolean {
  if (own) return false;
  const files = [...data.files], links = noteLinks(data.getData(URI_LIST).split(/\r?\n/));
  const text = data.getData("text/plain").trim();
  // The page may have only the address (Wayland gives it as text/plain) while the file arrives natively.
  // Ordinary prose has no scheme, and a drag that started here (`own`) already returned.
  if (!links.length && /^https?:\/\/\S+$/i.test(text)) links.push(text);
  if (!files.length && !links.length) return false;
  if (!view.state.readOnly) takeComponents(view, "page", files, (file) => file.name, links, (batch) => batch, x, y);
  return true;
}

/** A drag that began on this page (text of a note, a link in a card) is not from outside. */
let own = false;
globalThis.document?.addEventListener?.("dragstart", () => { own = true; }, true);
globalThis.document?.addEventListener?.("dragend", () => { own = false; }, true);

/** Let `el` take files from a file manager. Returns what stops it. */
export function takeDrops(el: HTMLElement, taker: DropTaker): () => void {
  takers.set(el, taker);
  const events = new AbortController();
  // A note being edited inside `el` (a card's text) has its own handler, and comes first (clipboard.ts).
  el.addEventListener("dragover", (event) => {
    nextGesture(event);
    const types = event.dataTransfer?.types;
    if (own || event.defaultPrevented || !types || ![...types].some((type) => type === "Files" || type === URI_LIST || type === "text/plain" && taker.text)) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = taker.ready() ? "copy" : "none";
  }, { signal: events.signal });
  // Where the webview gives the page the files, or the links, itself.
  el.addEventListener("drop", (event) => {
    const data = event.dataTransfer;
    if (own || event.defaultPrevented || !data) return;
    const files = [...data.files], links = webLinks(data.getData(URI_LIST).split(/\r?\n/)), text = data.getData("text/plain");
    if (!files.length && !links.length && !(taker.text && text.trim())) return;
    event.preventDefault();
    if (!taker.ready()) return;
    const pages = links.length ? links : /^https?:\/\/\S+$/i.test(text.trim()) ? [text.trim()] : [];
    if (files.length || pages.length && taker.links) {
      takeComponents(taker, "page", files, (file) => file.name, pages, (batch) => batch, event.clientX, event.clientY);
    } else taker.text?.(text, event.clientX, event.clientY);
  }, { signal: events.signal });
  return () => { takers.delete(el); events.abort(); };
}

function takerAt(x: number, y: number): DropTaker | null {
  for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
    const taker = takers.get(el);
    if (taker) return taker.ready() ? taker : null;
  }
  return null;
}

/** Drops whose files may not be read yet, by grant. */
const waiting = new Map<number, () => void>();

/**
 * What was dropped at a point: files are saved and embedded there once they may be read
 * (`dropReady`); a web link dragged from a browser goes in as text. Over a board or a drawing, it takes them.
 */
export function dropOutside(handed: Handed, x: number, y: number) {
  const items = handed.paths;
  if (!items.length) return;
  const view = noteAt(x, y);
  // A drag can carry both: a browser's, of a page and a file.
  const links = noteLinks(items), paths = items.filter((item) => !links.includes(item));
  const target = view ?? takerAt(x, y);
  if (!target || view?.state.readOnly) return;
  const files = (batch: string[]) => new Promise<Incoming>((resolve) =>
    waiting.set(handed.grant, () => resolve(readOutside({ grant: handed.grant, paths: batch }))));
  takeComponents(target, "window", paths, (path) => path, view ? links : webLinks(links), files, x, y);
}

/** The files of a drop may be read now. */
export function dropReady(grant: number) {
  waiting.get(grant)?.();
  waiting.delete(grant);
}

/** Listen for drops from outside (the desktop app only). */
export async function installOutsideDrops() {
  if (!isTauri) return;
  // Where the drag is, from the page's own events: right at any display scale and zoom level.
  let over: { x: number; y: number } | null = null;
  document.addEventListener("dragover", (e) => { over = { x: e.clientX, y: e.clientY }; }, { capture: true, passive: true });
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  // The webview's own listeners: a drop is told only to the window it was made on.
  await getCurrentWebview().listen<number>("outside-drop-ready", ({ payload }) => dropReady(payload));
  await getCurrentWebview().listen<[Handed, number, number]>("outside-drop", ({ payload: [handed, x, y] }) => {
    // Where the page got no drag events (Windows), the window's own position, in device pixels.
    const p = over ?? { x: x / devicePixelRatio, y: y / devicePixelRatio };
    over = null;
    dropOutside(handed, p.x, p.y);
  });
}
