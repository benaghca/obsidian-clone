// Files from outside the vault (S1208 TE): copied in a file manager and pasted, or dropped on
// the window. WebKitGTK gives the page no files for either, only a `text/uri-list` type it
// cannot read, so both did nothing. The backend names the files and reads those, and no others
// (src-tauri/src/outside.rs); here they become the same File objects the browser would have given.
//
// Tauri takes a drop with a uri-list before the page sees it and tells the window what was
// dropped (`onDragDropEvent`). The page's part is to accept the drag (clipboard.ts `dragover`):
// a drag nothing accepts is never dropped.

import { EditorView } from "@codemirror/view";
import { api, isTauri } from "../api";
import { safeName } from "./attachments";
import { editorHost } from "./host";
import { skipped } from "./saveAttachments";

/** Read the files at `paths`, just pasted or dropped. One that can't be read is left out, with a notice that says why. */
export async function readOutside(paths: readonly string[]): Promise<File[]> {
  const files: File[] = [];
  for (const path of paths) {
    const name = safeName(path) ?? path;
    try {
      files.push(new File([await api.readOutsideFile(path)], name));
    } catch (err) {
      console.warn("Could not read a file from outside the vault", path, err);
      skipped(name, String(err instanceof Error ? err.message : err));
    }
  }
  return files;
}

/** The files a paste with a uri-list means (none for a list of web links). */
export const copiedFiles = async (): Promise<File[]> => readOutside(await api.clipboardFiles());

/** The note editor at a point of the window: the outermost one there that can save attachments. */
function noteAt(x: number, y: number): EditorView | null {
  let found: EditorView | null = null;
  for (let el = document.elementFromPoint(x, y)?.closest<HTMLElement>(".cm-editor"); el; el = el.parentElement?.closest<HTMLElement>(".cm-editor")) {
    const view = EditorView.findFromDOM(el);
    if (view?.state.facet(editorHost)?.saveAttachments) found = view;
  }
  return found;
}

/** What was dropped at a point: files are saved and embedded there; a web link dragged from a browser goes in as text. */
export function dropOutside(items: readonly string[], x: number, y: number) {
  const view = noteAt(x, y);
  if (!view || view.state.readOnly || !items.length) return;
  const at = view.posAtCoords({ x, y }, false);
  view.focus();
  const links = items.filter((item) => /^(?:https?|mailto):/i.test(item));
  if (links.length) {
    const insert = links.join(view.state.lineBreak);
    view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, userEvent: "input.drop", scrollIntoView: true });
    return;
  }
  void view.state.facet(editorHost)!.saveAttachments!(view, readOutside(items), at, true);
}

/** Listen for drops from outside (the desktop app only). */
export async function installOutsideDrops() {
  if (!isTauri) return;
  // Where the drag is, from the page's own events: right at any display scale and zoom level.
  let over: { x: number; y: number } | null = null;
  document.addEventListener("dragover", (e) => { over = { x: e.clientX, y: e.clientY }; }, { capture: true, passive: true });
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  await getCurrentWebview().onDragDropEvent(({ payload }) => {
    if (payload.type === "enter") over = null;
    if (payload.type !== "drop") return;
    // Where the page got no drag events (Windows), the window's own position, in device pixels.
    const p = over ?? { x: payload.position.x / devicePixelRatio, y: payload.position.y / devicePixelRatio };
    dropOutside(payload.paths, p.x, p.y);
  });
}
