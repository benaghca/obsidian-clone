// Explorer moves use the tab drag's threshold/ghost and the shared pointer
// driver. Measure rows at drag start, then only again after auto-expansion;
// scrolling changes their offset, not their measured content coordinates.
import { BlockType, type EditorView } from "@codemirror/view";
import type { FileEntry } from "../api";
import { moveFile } from "../fileOps";
import { fileName, isUnder, noteName, parentDir } from "../paths";
import type { Workspace } from "../workspace";
import { dragPointer, h } from "./dom";
import { dragGhost, THRESHOLD } from "./tabDrag";
import { dropLinkText, topLevelPaths } from "./treeSelect";

type Entry = Pick<FileEntry, "path" | "is_dir">;

/** Empty tree space means root; files mean their parent; a folder cannot contain itself. */
export function treeDropTarget(dragged: Entry, over: Entry | null): string | null {
  const folder = over ? over.is_dir ? over.path : parentDir(over.path) : "";
  return dragged.is_dir && isUnder(folder.toLowerCase(), dragged.path.toLowerCase()) ? null : folder;
}

/** Observed edge speeds: about 200/500/1600 px/s at 40/25/10 px. */
export function treeScrollSpeed(distance: number): number {
  return distance > 40 ? 0 : distance >= 25 ? 200 + (40 - distance) * 20 : 500 + (25 - Math.max(0, distance)) * 1100 / 15;
}

/** The note editor under the pointer, when a drop there can insert a link. */
function editorUnder(ws: Workspace, x: number, y: number): EditorView | null {
  const dom = document.elementFromPoint(x, y)?.closest<HTMLElement>(".cm-editor");
  if (!dom || dom.classList.contains("is-reading-mode")) return null;
  for (const group of ws.groups()) {
    if (!ws.editors.has(group)) continue;
    const view = ws.editors.viewOf(group);
    if (view.dom === dom && ws.editors.pathOf(view)) return view;
  }
  return null;
}

/** Whether the pointer is over an embed drawn in the note, or a block drawn in place of source lines (a table). */
function overDrawnBlock(view: EditorView, x: number, y: number): boolean {
  const el = document.elementFromPoint(x, y);
  if (el?.closest(".internal-embed") && view.contentDOM.contains(el)) return true;
  const at = y - view.documentTop;
  const block = view.elementAtHeight(at);
  return block.type === BlockType.WidgetRange && at >= block.top && at < block.bottom;
}

export function startTreeDrag(
  down: PointerEvent,
  entry: FileEntry,
  list: HTMLElement,
  ws: Workspace,
  expand: (path: string) => void,
  /** The press became a drag: the tree may be redrawn from here on (`redrawn`). */
  started: () => void,
  paths: readonly string[] = [entry.path],
) {
  let row: HTMLElement | undefined;
  const focus = document.activeElement as HTMLElement | null;
  let draggedPaths = paths.length > 1 ? paths : [entry.path];
  let fileEntries = new Map(ws.vault.files.map((file) => [file.path, file]));
  const linking = draggedPaths.some((path) => fileEntries.get(path) && !fileEntries.get(path)!.is_dir);
  // Keep the editor's selection/focus, including on Escape; a click still opens the row.
  down.preventDefault();
  let ghost: HTMLElement | null = null;
  const destination = h("span", { class: "drag-ghost-destination" });
  let dropView: EditorView | null = null;
  let dropAt = -1;
  let tookFocus = false;
  let bounds: DOMRect;
  let measured: { entry: FileEntry; row: HTMLElement; top: number; bottom: number; collapsed: boolean }[] = [];
  let x = down.clientX, y = down.clientY;
  let target: string | null = null;
  let highlight: HTMLElement | null = null;
  let hover = "", timer = 0, scrollFrame = 0, lastTime = 0, velocity = 0;
  const listening = new AbortController();
  // A rename under way at the press (its blur commits it) can move what is dragged.
  const unfollow = ws.onMove((swap) => {
    entry = { ...entry, path: swap(entry.path) };
    draggedPaths = draggedPaths.map(swap);
  });

  /** Read the tree as it is drawn now. False when something dragged is no longer in the vault. */
  function measure(): boolean {
    bounds = list.getBoundingClientRect();
    const entries = fileEntries = new Map(ws.vault.files.map((f) => [f.path, f]));
    measured = [...list.querySelectorAll<HTMLElement>(".tree-item-self[data-path]")].flatMap((row) => {
      const entry = entries.get(row.dataset.path!);
      if (!entry) return [];
      const r = row.getBoundingClientRect();
      return [{ entry, row, top: r.top - bounds.top + list.scrollTop, bottom: r.bottom - bounds.top + list.scrollTop, collapsed: !!row.querySelector(".collapse-icon.is-collapsed") }];
    });
    row?.classList.remove("is-being-dragged");
    row = measured.find((m) => m.entry.path === entry.path)?.row;
    row?.classList.add("is-being-dragged");
    return draggedPaths.every((path) => entries.has(path));
  }

  function paint() {
    if (!ghost) return;
    ghost.style.transform = `translate(${x + 12}px, ${y + 12}px)`;
    const inside = x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
    const at = y - bounds.top + list.scrollTop;
    const over = inside ? measured.find((m) => at >= m.top && at < m.bottom) : undefined;
    target = inside ? treeDropTarget(entry, over?.entry ?? null) : null;
    const next = target === null ? null : target === "" ? list : measured.find((m) => m.entry.path === target)?.row.parentElement ?? null;
    if (next !== highlight) {
      highlight?.classList.remove("is-being-dragged-over");
      highlight = next;
      highlight?.classList.add("is-being-dragged-over");
    }
    destination.hidden = target === null;
    destination.textContent = target === null ? "" : `Move into “${target ? fileName(target) : ws.vault.name}”`;
    window.dispatchEvent(new CustomEvent("grove:explorer-drag", { detail: { entry, paths: draggedPaths, x, y } }));
    const view = linking ? editorUnder(ws, x, y) : null;
    if (view) {
      // Over an editable note: the caret follows, and the file is not also moved.
      if (target !== null) {
        target = null;
        highlight?.classList.remove("is-being-dragged-over");
        highlight = null;
        destination.hidden = true;
        destination.textContent = "";
      }
      dropView = view;
      // Over a drawn block (an embed, a table, a callout) the nearest place is the start of its source: the
      // link would be glued onto the embed's line. Obsidian takes no drop there; nor does this (S1208 SS).
      const pos = overDrawnBlock(view, x, y) ? null : view.posAtCoords({ x, y }, false);
      if (pos == null) dropAt = -1;
      else if (pos !== dropAt) {
        dropAt = pos;
        view.dispatch({ selection: { anchor: pos }, userEvent: "select" });
        if (!tookFocus) {
          view.focus();
          tookFocus = true;
        }
      }
    } else {
      dropView = null;
      dropAt = -1;
    }
    const folder = target !== null && over?.collapsed ? over.entry.path : "";
    if (folder !== hover) {
      clearTimeout(timer);
      hover = folder;
      if (folder) timer = window.setTimeout(() => {
        timer = 0;
        expand(folder);
        measure();
        paint();
        scroll();
      }, 750);
    }
  }

  function tick(now: number) {
    scrollFrame = 0;
    const before = list.scrollTop;
    list.scrollTop += velocity * Math.min(50, now - lastTime) / 1000;
    lastTime = now;
    paint();
    if (list.scrollTop !== before) scrollFrame = requestAnimationFrame(tick);
  }

  function scroll() {
    velocity = x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom ? 0
      : y < bounds.top + 40 ? -treeScrollSpeed(y - bounds.top)
      : y > bounds.bottom - 40 ? treeScrollSpeed(bounds.bottom - y) : 0;
    if (!velocity) { cancelAnimationFrame(scrollFrame); scrollFrame = 0; }
    else if (!scrollFrame) { lastTime = performance.now(); scrollFrame = requestAnimationFrame(tick); }
  }

  const cancel = dragPointer(down, list, (event) => {
    x = event.clientX; y = event.clientY;
    if (!ghost) {
      if (Math.hypot(x - down.clientX, y - down.clientY) < THRESHOLD) return;
      started();
      if (!measure()) return cancel();
      const title = draggedPaths.length > 1 ? `${draggedPaths.length} items` : entry.is_dir ? entry.name : noteName(entry.path);
      ghost = dragGhost(title, draggedPaths.length > 1 ? "files" : entry.is_dir ? "folder-closed" : "file");
      ghost.classList.add("mod-tree");
      ghost.append(destination);
      document.body.append(ghost);
      if (!document.querySelector(".canvas-view")) document.body.classList.add("is-grabbing");
      // Capture only after the threshold. A drag's eventual click belongs
      // to the list, so it cannot open/toggle the pressed or destination row.
      list.setPointerCapture(down.pointerId);
    }
    paint();
    scroll();
  }, (cancelled) => {
    listening.abort();
    unfollow();
    clearTimeout(timer);
    cancelAnimationFrame(scrollFrame);
    highlight?.classList.remove("is-being-dragged-over");
    row?.classList.remove("is-being-dragged");
    document.body.classList.remove("is-grabbing");
    const dragged = !!ghost;
    if (dragged) window.dispatchEvent(new CustomEvent("grove:explorer-drag", { detail: { entry, paths: draggedPaths, x, y, done: true, cancelled } }));
    const view = dropView;
    const at = dropAt;
    const text = dragged && !cancelled && view && at >= 0
      ? dropLinkText(draggedPaths, (path) => !!fileEntries.get(path)?.is_dir, ws.editors.pathOf(view), (target, from) => ws.linkTo(target, from))
      : "";
    ghost?.remove();
    ghost = null;
    if (text && view) {
      const from = Math.min(at, view.state.doc.length);
      view.dispatch({ changes: { from, insert: text }, selection: { anchor: from + text.length }, userEvent: "input" });
      view.focus();
    } else if (dragged && focus?.isConnected) focus.focus({ preventScroll: true });
    if (!text && dragged && !cancelled && target !== null) {
      const folder = target;
      void (async () => {
        for (const path of topLevelPaths(draggedPaths, (item) => !!fileEntries.get(item)?.is_dir)) {
          try {
            await moveFile(ws, path, folder);
          } catch (err) {
            console.warn(`Could not move ${path}`, err);
          }
        }
      })();
    }
  }, false);
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }, { capture: true, signal: listening.signal });
  /** The tree was drawn again during the drag: go on over the new rows. */
  const redrawn = () => {
    if (!ghost) return;
    if (!measure()) return cancel();
    paint();
  };
  return { cancel, redrawn };
}
