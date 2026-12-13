// Open canvas tabs save their edits after a short pause. The writer is owned
// by the path, so a closed tab's failed save is still flushed on quit, and a
// rename retargets it instead of leaving a retry on the old path.

import { createOwnedSaves, type OwnedHandle, type OwnedHooks } from "../ownedSave";
import { api } from "../api";
import { pageOwnsDisk } from "../vaultRoot";
import { applyFileMoves, filePathMoves } from "./document";

interface PendingCanvas {
  readonly path: string;
  /** Write the waiting edit now, if any. */
  save(): Promise<void>;
  /** A file moved: the view's board, undo and redo take it now (every open view hears it). */
  move?(change: (text: string) => string | null): void;
  /**
   * Another writer changed the board on disk to `text`, in more than file-card paths: show it.
   * `before` is the disk text the page had before, to tell what that writer changed.
   */
  replace?(text: string, before: string | null): void;
}

const open = new Set<PendingCanvas>();
const inflight = new Set<{ path: string; work: Promise<void> }>();
const owned = createOwnedSaves(300, { conflict: (path, disk) => boardChanged(path, disk) ? owned.held(path) : null });

/** A board's text as the backend compares it: no byte order mark, "\n" line breaks. */
const plain = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

type KeepCopy = (path: string, text: string) => true | Promise<boolean>;
let keepCopy: KeepCopy | null = null;
/** Unsaved text whose conflicted copy landed after its record could not be journaled. */
const kept = new Map<string, string>();
/** Boards whose conflicted copy is being created and is not kept yet. */
const keeping = new Set<string>();

/** Where unsaved text that a newer board on disk replaces is kept (fileOps.keepCanvasCopy). */
export function useCanvasCopies(keep: KeepCopy): void {
  keepCopy = keep;
}

/**
 * Another writer changed the board at `path` on disk to `disk` (S1208 SK review r3): another
 * window, another program, or this window's update after a move. It is compared with the disk
 * text this page's unsaved text and views were based on.
 * - Equal: nothing to do.
 * - Only file cards moved, every card on a moved path (a rename's update of the board, from any
 *   window, in either order with the rename's own news): the unsaved text and every open view
 *   take those moves. True: the unsaved text stays, and saves over the new disk text.
 * - Anything else: views show the disk (false). Unsaved text is kept first as a conflicted copy.
 *   It is dropped, and the base moves to the new board, only once the copy is kept (review r4):
 *   its record is in the write journal, or, when storage refused that, its create has landed.
 *   Until then this throws, so a save fails and is tried again later, and nothing is dropped.
 */
export function boardChanged(path: string, disk: string): boolean {
  const base = owned.base(path);
  if (base !== null && plain(base) === plain(disk)) return true;
  // This page's own write, seen before it is acknowledged (review r4): the base moves on the ack.
  const sending = owned.sending(path);
  if (sending !== null && plain(sending) === plain(disk)) return true;
  const moved = base === null ? null : filePathMoves(plain(base), plain(disk));
  if (moved) {
    owned.setBase(path, disk);
    const change = (text: string) => applyFileMoves(text, moved);
    owned.rewrite(path, change);
    for (const canvas of [...open]) if (canvas.path === path) canvas.move?.(change);
    return true;
  }
  const held = owned.held(path);
  if (held !== null && kept.get(path) !== held) {
    // Nowhere to keep it (no view has opened in this page): it stays unsaved, and a save retries.
    if (!keepCopy) throw new Error(`No place to keep the unsaved edits of ${path}`);
    if (keeping.has(path)) throw new Error(`The unsaved edits of ${path} are still being kept`);
    const done = keepCopy(path, held);
    if (done !== true) {
      keeping.add(path);
      void done.then((ok) => {
        keeping.delete(path);
        if (!ok) return;
        kept.set(path, held);
        // The copy is kept now: settle with the board on disk as it is by then.
        checkBoard(path);
      });
      throw new Error(`The unsaved edits of ${path} are not kept yet`);
    }
  }
  kept.delete(path);
  if (held !== null) owned.drop(path);
  owned.setBase(path, disk);
  for (const canvas of [...open]) if (canvas.path === path) canvas.replace?.(disk, base);
  return false;
}

/** The latest read of each board, while one is out (its entry goes with its reply). */
const reads = new Map<string, number>();
let readSeq = 0;
/**
 * Read the board at `path` for this page (S1208 SK review r4, r5, r6): a view's first read, a
 * change event's, and the read once a conflicted copy is kept all go through here. `take` gets
 * the reply only while it is the latest read of that board and no save of this page landed
 * while it was out: such a reply may hold the board from before that save, so it is read again.
 * A reply a newer read overtook goes to `overtaken`; a failed read to `failed`.
 */
export function readBoard(path: string, take: (text: string) => void, overtaken: () => void = () => {}, failed: () => void = () => {}): void {
  const mine = ++readSeq, at = owned.published(path);
  reads.set(path, mine);
  const latest = () => reads.get(path) === mine;
  void api.readNote(path).then((text) => {
    if (!latest()) { overtaken(); return; }
    if (owned.published(path) !== at) { readBoard(path, take, overtaken, failed); return; }
    reads.delete(path);
    take(text);
  }, () => {
    if (!latest()) { overtaken(); return; }
    reads.delete(path);
    failed();
  });
}

/** Read the board at `path` and compare it with this page's (boardChanged). */
export function checkBoard(path: string): void {
  readBoard(path, (text) => {
    if (!pageOwnsDisk()) return;
    try { boardChanged(path, text); } catch (err) { console.warn(err); }
  });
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
  void work.finally(() => inflight.delete(entry)).catch(() => {}); // its caller hears a failure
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
export function snapshotCanvases(): { path: string; text: string; gen: number; base?: string }[] {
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
