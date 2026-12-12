// Open canvas tabs save their edits after a short pause. The writer is owned
// by the path, so a closed tab's failed save is still flushed on quit, and a
// rename retargets it instead of leaving a retry on the old path.

import { createOwnedSaves, type OwnedHandle, type OwnedHooks } from "../ownedSave";

interface PendingCanvas {
  readonly path: string;
  /** Write the waiting edit now, if any. */
  save(): Promise<void>;
  /**
   * Point the view's board and its undo and redo at moved files. `wrote`: the text a move just
   * wrote to disk; a clean view that does not show it reads the board again.
   */
  retarget?(change: (text: string) => string | null, wrote: string | null): void;
}

const open = new Set<PendingCanvas>();
const inflight = new Set<{ path: string; work: Promise<void> }>();
const owned = createOwnedSaves(300);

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
 * A move changes a board this page holds: its unsaved text, once (false when there is none),
 * then each open view's own board and history. No view edits the shared text for it, so a
 * sibling split's older copy cannot replace another's unsaved edit (S1208 SK review r1).
 */
export function retargetHeldCanvas(path: string, change: (text: string) => string | null): boolean {
  if (!owned.rewrite(path, change)) return false;
  retargetCanvasViews(path, change, null);
  return true;
}

/** Point every open view of `path` at moved files; see PendingCanvas.retarget. */
export function retargetCanvasViews(path: string, change: (text: string) => string | null, wrote: string | null): void {
  for (const canvas of [...open]) if (canvas.path === path) canvas.retarget?.(change, wrote);
}

/** Tell the vault about a write of `path` as the board's own: open views do not drop or reload. */
export function echoCanvas(path: string, notify: () => void): void {
  owned.echo(path, notify);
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
