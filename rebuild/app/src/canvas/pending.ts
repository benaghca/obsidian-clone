// Open canvas tabs save their edits after a short pause. The writer is owned
// by the path, so a closed tab's failed save is still flushed on quit, and a
// rename retargets it instead of leaving a retry on the old path.

import { createOwnedSaves, type OwnedHandle, type OwnedHooks } from "../ownedSave";
import { applyFileMoves, filePathMoves } from "./document";

interface PendingCanvas {
  readonly path: string;
  /** Write the waiting edit now, if any. */
  save(): Promise<void>;
  /** A file moved: the view's board, undo and redo take it now (every open view hears it). */
  move?(change: (text: string) => string | null): void;
  /** Another writer changed the board on disk to `text`, in more than file-card paths: show it. */
  replace?(text: string): void;
}

const open = new Set<PendingCanvas>();
const inflight = new Set<{ path: string; work: Promise<void> }>();
const owned = createOwnedSaves(300, { conflict: (path, disk) => boardChanged(path, disk) ? owned.held(path) : null });

/** A board's text as the backend compares it: no byte order mark, "\n" line breaks. */
const plain = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

let keepCopy: ((path: string, text: string) => void) | null = null;

/** Where unsaved text that a newer board on disk replaces is kept (fileOps.keepCanvasCopy). */
export function useCanvasCopies(keep: (path: string, text: string) => void): void {
  keepCopy = keep;
}

/**
 * Another writer changed the board at `path` on disk to `disk` (S1208 SK review r3): another
 * window, another program, or this window's update after a move. It is compared with the disk
 * text this page's unsaved text and views were based on.
 * - Equal: nothing to do.
 * - Only file cards moved (a rename's update of the board, from any window, in either order
 *   with the rename's own news): the unsaved text and every open view take those moves. True:
 *   the unsaved text stays, and saves over the new disk text.
 * - Anything else: views show the disk. Unsaved text is kept first as a conflicted copy, in the
 *   write journal in the same turn, so neither a later keystroke nor a close loses it. False.
 */
export function boardChanged(path: string, disk: string): boolean {
  const base = owned.base(path);
  if (base !== null && plain(base) === plain(disk)) return true;
  const moved = base === null ? null : filePathMoves(plain(base), plain(disk));
  owned.setBase(path, disk);
  if (moved) {
    const change = (text: string) => applyFileMoves(text, moved);
    owned.rewrite(path, change);
    for (const canvas of [...open]) if (canvas.path === path) canvas.move?.(change);
    return true;
  }
  const held = owned.held(path);
  if (held !== null) {
    // Nowhere to keep it (no view has opened in this page): it stays unsaved, and a save retries.
    if (!keepCopy) throw new Error(`No place to keep the unsaved edits of ${path}`);
    keepCopy(path, held);
    owned.drop(path);
  }
  for (const canvas of [...open]) if (canvas.path === path) canvas.replace?.(disk);
  return false;
}

/** Track an open canvas tab until the returned function is called. */
export function trackCanvas(canvas: PendingCanvas): () => void {
  open.add(canvas);
  return () => open.delete(canvas);
}

/** Remember a write that must finish even if its tab has already closed. */
export function holdCanvasWrite(path: string, work: Promise<void>): Promise<void> {
  const entry = { path, work };
  inflight.add(entry);
  void work.finally(() => inflight.delete(entry));
  return work;
}

/** The one writer for this canvas path. A later view of the same path adopts it. */
export function attachCanvas(path: string, hooks?: OwnedHooks): OwnedHandle {
  return owned.attach(path, hooks);
}

export function holdCanvases(under: (path: string) => boolean): void {
  owned.hold(under);
}

export function releaseCanvases(under: (path: string) => boolean): void {
  owned.release(under);
}

export function retargetCanvases(under: (path: string) => boolean, swap: (path: string) => string): void {
  owned.retarget(under, swap);
}

export function discardCanvases(under: (path: string) => boolean): void {
  owned.discard(under);
}

export function canvasesPending(which: (path: string) => boolean = () => true): boolean {
  return owned.pending(which);
}

/**
 * A file moved (S1208 SK review r3). In one turn, with no await: the unsaved text this page holds
 * for each board takes it once, then every open view's board, undo and redo. No view edits the
 * shared text for it, so a sibling split's older copy cannot replace another's unsaved edit. The
 * unsaved text then saves as the user's own edit always does; nothing here writes a file.
 */
export function moveOpenCanvases(change: (text: string) => string | null): void {
  for (const { path } of owned.snapshot()) owned.rewrite(path, change);
  for (const canvas of [...open]) canvas.move?.(change);
}

/** Dirty canvas text a vault reload has to keep. */
export function snapshotCanvases(): { path: string; text: string; gen: number }[] {
  return owned.snapshot();
}

/** Write the waiting edits of every canvas whose path passes `which`. */
export async function saveCanvases(which: (path: string) => boolean = () => true): Promise<boolean> {
  const jobs = [
    ...[...open].filter((canvas) => which(canvas.path)).map((canvas) => canvas.save()),
    ...[...inflight].filter((entry) => which(entry.path)).map((entry) => entry.work),
  ];
  const [saved] = await Promise.all([owned.save(which), Promise.all(jobs)]);
  return saved;
}
