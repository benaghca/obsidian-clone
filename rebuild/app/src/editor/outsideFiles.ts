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

/** The files a paste with a uri-list means (none for a list of web links). */
export const copiedFiles = async (): Promise<AsyncGenerator<File>> => readOutside(await api.clipboardFiles());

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
}
const takers = new WeakMap<Element, DropTaker>();

/** Let `el` take files from a file manager. Returns what stops it. */
export function takeDrops(el: HTMLElement, taker: DropTaker): () => void {
  takers.set(el, taker);
  const events = new AbortController();
  // A note being edited inside `el` (a card's text) has its own handler, and comes first (clipboard.ts).
  el.addEventListener("dragover", (event) => {
    const types = event.dataTransfer?.types;
    if (event.defaultPrevented || !types || ![...types].some((type) => type === "Files" || type === URI_LIST)) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = taker.ready() ? "copy" : "none";
  }, { signal: events.signal });
  // Where the webview gives the page the files itself.
  el.addEventListener("drop", (event) => {
    const files = event.dataTransfer ? [...event.dataTransfer.files] : [];
    if (event.defaultPrevented || !files.length) return;
    event.preventDefault();
    if (taker.ready()) taker.files(files, event.clientX, event.clientY);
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
  const links = items.filter((item) => /^(?:https?|mailto):/i.test(item));
  const files = () => new Promise<Incoming>((resolve) => waiting.set(handed.grant, () => resolve(readOutside(handed))));
  const taker = view ? null : takerAt(x, y);
  if (taker) {
    const pages = links.filter((link) => /^http/i.test(link));
    if (pages.length) taker.links?.(pages, x, y);
    else if (!links.length) taker.files(files(), x, y);
    return;
  }
  if (!view || view.state.readOnly) return;
  const at = view.posAtCoords({ x, y }, false);
  view.focus();
  if (links.length) {
    const insert = links.join(view.state.lineBreak);
    view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, userEvent: "input.drop", scrollIntoView: true });
    return;
  }
  void view.state.facet(editorHost)!.saveAttachments!(view, files(), at, true);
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
