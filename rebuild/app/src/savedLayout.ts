// The layout as saved per vault: the split tree (layout.ts) with each tab
// reduced to what brings it back (its note or view, mode, pin, history and
// place in the note). Reading checks every field, and drops tabs and history
// entries whose notes are gone.

import { EditorSelection } from "@codemirror/state";
import { viewportsOf } from "./canvas/viewports";
import type { ViewMode } from "./editor/editor";
import type { LayoutJSON } from "./layout";
import { mediaKind } from "./media";
import { FILE_VIEWS, memoryOf, parseViewEntry, type Tab, type ViewType } from "./tabs";

export interface SavedTab {
  path: string | null;
  type?: ViewType;
  file?: string | null;
  mode: ViewMode;
  pinned: boolean;
  backlinks?: boolean;
  /** "Link with tab...": tabs saved with the same number are linked. */
  link?: number;
  back: string[];
  forward: string[];
  scroll?: number;
  sel?: [number, number];
  /** Where a canvas or a drawing was left: its middle and its zoom. */
  camera?: [cx: number, cy: number, scale: number];
}

export interface SavedWorkspace {
  v: 1;
  root: LayoutJSON<SavedTab>;
  active: number;
  /**
   * Recently shown files, most recent first (S1208 SP): the quick switcher's empty list after a
   * restart, as Obsidian keeps `lastOpenFiles`. Missing in older layouts.
   */
  recent?: string[];
}

/** A tab as saved (its memory should be up to date: see NoteEditors.remember). */
export function saveTab(tab: Tab): SavedTab {
  const saved: SavedTab = { path: tab.path, mode: tab.mode, pinned: tab.pinned, back: tab.back.slice(-20), forward: tab.forward.slice(-20) };
  if (tab.backlinks) saved.backlinks = true;
  if (tab.link) saved.link = tab.link;
  if (tab.type) {
    saved.type = tab.type;
    if (tab.type !== "graph") saved.file = tab.viewFile ?? null;
  }
  const camera = viewportsOf(tab.type)?.get(tab);
  if (camera && camera.path === tab.viewFile) saved.camera = [camera.cx, camera.cy, camera.scale];
  const memory = memoryOf(tab, tab.path);
  if (memory) {
    if (memory.scrollTop !== null) saved.scroll = Math.round(memory.scrollTop);
    if (memory.selection) saved.sel = [memory.selection.main.anchor, memory.selection.main.head];
  }
  return saved;
}

/** What a saved tab shows, if it can still be shown: null when its note, or the file its view shows, is gone. Makes nothing. */
export function savedTarget(saved: SavedTab, isNote: (path: unknown) => path is string, isFile: (path: string) => boolean): { type?: ViewType; path: string | null; viewFile?: string | null } | null {
  if (!saved || typeof saved !== "object") return null;
  const named = saved.type === "graph" || saved.type === "localgraph" || saved.type === "backlinks" || FILE_VIEWS.has(saved.type) ? saved.type : undefined;
  // An older layout stored a recording or PDF as a note path. Open it as that file.
  const type = named ?? (!saved.type && typeof saved.path === "string" ? mediaKind(saved.path) ?? undefined : undefined);
  if (!type) return saved.path === null ? { path: null } : isNote(saved.path) ? { path: saved.path } : null;
  if (type === "graph") return { type, path: null };
  if (type === "localgraph" || type === "backlinks") return { type, path: null, viewFile: isNote(saved.file) ? saved.file : null };
  const file = typeof saved.file === "string" ? saved.file : !saved.type && typeof saved.path === "string" ? saved.path : null;
  // Its file is gone: an empty, editable board under the old name would pass for the board emptied (S1208 TC).
  return file && !isFile(file) ? null : { type, path: null, viewFile: file };
}

/** A saved tab, filled into a new `blank` one; null when its note, or the file its view shows (`isFile`), no longer exists. */
export function loadTab(saved: SavedTab, blank: () => Tab, isNote: (path: unknown) => path is string, isFile: (path: string) => boolean = () => true): Tab | null {
  const target = savedTarget(saved, isNote, isFile);
  if (!target) return null;
  const { type, path, viewFile } = target;
  const keptHistory = (entry: unknown): string | null => {
    if (isNote(entry)) return entry;
    if (typeof entry !== "string") return null;
    const view = parseViewEntry(entry);
    if (view) return FILE_VIEWS.has(view.type) && !(view.file && isFile(view.file)) ? null : entry;
    // An older layout stored a recording or PDF as a raw path in the history stacks.
    const kind = mediaKind(entry);
    return kind && isFile(entry) ? `\0${kind}\0${entry}` : null;
  };
  const history = (entries: unknown): string[] => Array.isArray(entries)
    ? entries.flatMap((entry) => {
      const kept = keptHistory(entry);
      return kept ? [kept] : [];
    })
    : [];
  const tab = blank();
  tab.path = path;
  if (type) {
    tab.type = type;
    if (viewFile !== undefined) tab.viewFile = viewFile;
  }
  tab.mode = saved.mode === "source" || saved.mode === "reading" ? saved.mode : "live";
  tab.pinned = saved.pinned === true;
  tab.backlinks = saved.backlinks === true;
  if (Number.isSafeInteger(saved.link) && saved.link! > 0) tab.link = saved.link;
  tab.back = history(saved.back);
  tab.forward = history(saved.forward);
  if (path && typeof saved.scroll === "number") {
    const sel = Array.isArray(saved.sel) ? EditorSelection.single(Number(saved.sel[0]) || 0, Number(saved.sel[1]) || 0) : null;
    tab.memory = { path, scrollTop: saved.scroll, selection: sel };
  }
  if (tab.viewFile && Array.isArray(saved.camera) && saved.camera.length === 3 && saved.camera.every(Number.isFinite) && saved.camera[2] > 0) {
    const [cx, cy, scale] = saved.camera;
    viewportsOf(tab.type)?.set(tab, { path: tab.viewFile, cx, cy, scale });
  }
  return tab;
}
