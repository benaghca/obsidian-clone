// Canvas and drawing views share a checked writer per path. The disk base belongs
// to every split, so a fresh read must reach all of them before that base advances.
import { api } from "./api";
import { createOwnedSaves, type OwnedHandle, type OwnedHooks } from "./ownedSave";
import { pageOwnsDisk } from "./vaultRoot";

type Change = (text: string) => string | null;
type KeepCopy = (path: string, text: string) => true | Promise<boolean>;
type SurfaceView = {
  readonly path: string;
  save(): Promise<void>;
  finishInput?(): void;
} & ({ move?: never; replace?: never } | {
  move(change: Change): void;
  replace(text: string, before: string | null): void;
});
interface BoardRead { waiting: { take: (text: string) => void; failed: () => void; key?: string }[] }

// The backend compares bases in editor form but readNote can return CRLF.
const plain = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
const matches = (base: string | null, disk: string) => base !== null && (base === disk || plain(base) === plain(disk));

export function createSurfaceSaves(fileMoves?: (before: string, after: string) => Change | null) {
  const open = new Set<SurfaceView>();
  const inflight = new Set<{ path: string; work: Promise<void> }>();
  const reads = new Map<string, BoardRead>();
  const staged = new Map<string, string>();
  const owned = createOwnedSaves(300, {
    loaded: reconcile,
    conflict: (path, disk) => reconcile(path, disk) ? owned.held(path) : null,
  });
  let keepCopy: KeepCopy | null = null;
  const kept = new Map<string, string>();
  const keeping = new Set<string>();

  function move(path: string, change: Change) {
    owned.rewrite(path, change);
    for (const view of [...open]) if (view.path === path) view.move?.(change);
  }

  // A file-card move can be applied to local edits and history. For any other
  // outside change keep the unsaved version before replacing the open models.
  function reconcile(path: string, disk: string): boolean {
    const base = owned.base(path);
    if (matches(base, disk) || matches(owned.sending(path), disk) || matches(staged.get(path) ?? null, disk)) return true;
    const change = base === null ? null : fileMoves?.(plain(base), plain(disk));
    if (change) {
      move(path, change);
      owned.setBase(path, disk);
      return true;
    }
    // Include text still being typed in a drawing in any conflicted copy.
    for (const view of [...open]) if (view.path === path) view.finishInput?.();
    const held = owned.held(path);
    if (held !== null && kept.get(path) !== held) {
      if (!keepCopy) throw new Error(`No place to keep the unsaved edits of ${path}`);
      if (keeping.has(path)) throw new Error(`The unsaved edits of ${path} are still being kept`);
      const done = keepCopy(path, held);
      if (done !== true) {
        // Storage refused the journal record. Until the create lands, keep
        // the edit and the old base so even a concurrent flush stays checked.
        keeping.add(path);
        void done.then((ok) => {
          keeping.delete(path);
          if (!ok) return;
          kept.set(path, held);
          check(path);
        });
        throw new Error(`The unsaved edits of ${path} are not kept yet`);
      }
    }
    kept.delete(path);
    if (held !== null) owned.drop(path);
    for (const view of [...open]) if (view.path === path) view.replace?.(disk, base);
    owned.setBase(path, disk);
    return false;
  }

  // All callers take the newest read, including two splits opening together.
  // A save that landed during a read makes its reply potentially stale.
  function read(path: string, take: (text: string) => void, failed: () => void = () => {}, key?: string) {
    const waiting = (reads.get(path)?.waiting ?? []).filter((w) => key === undefined || w.key !== key);
    const request = { waiting: [...waiting, { take, failed, key }] };
    reads.set(path, request);
    sendRead(path, request);
  }

  function sendRead(path: string, request: BoardRead): void {
    if (staged.has(path)) return;
    const at = owned.published(path);
    void api.readNote(path).then((text) => {
      if (reads.get(path) !== request) return;
      if (owned.published(path) !== at) { sendRead(path, request); return; }
      reads.delete(path);
      for (const w of request.waiting) w.take(text);
    }, () => {
      if (reads.get(path) !== request) return;
      reads.delete(path);
      for (const w of request.waiting) w.failed();
    });
  }

  function check(path: string) {
    read(path, (text) => {
      if (!pageOwnsDisk()) return;
      try { reconcile(path, text); } catch (err) { console.warn(err); }
    }, undefined, "check");
  }

  function load(handle: OwnedHandle, take: (text: string) => void, failed: () => void) {
    if (handle.dirty) return take(handle.text());
    const path = handle.path();
    read(path, (text) => {
      if (handle.path() !== path || !pageOwnsDisk()) return;
      if (handle.dirty) return take(handle.text());
      handle.setBase(text);
      take(text);
    }, failed);
  }

  // Keep a proposed echo separate from the actual save base. Delay new saves
  // and re-read any outstanding watcher/first reads after the attempt settles.
  function stageLinks(path: string, disk: string, next: string | null, change: Change) {
    if (staged.has(path)) throw new Error(`Already updating links in ${path}`);
    if (owned.base(path) !== null) reconcile(path, disk.replace(/^\uFEFF/, ""));
    // Even when another writer already fixed the link, a first read in
    // flight could still deliver the board from before that writer's edit.
    const pending = reads.get(path);
    if (pending) reads.set(path, { waiting: pending.waiting });
    if (next !== null) staged.set(path, next);
    const finish = (landed: boolean) => {
      staged.delete(path);
      try {
        if (!landed) return;
        move(path, change);
        if (next !== null && matches(owned.base(path), disk)) owned.setBase(path, next);
      } finally {
        const waiting = reads.get(path);
        if (waiting) sendRead(path, waiting);
      }
    };
    if (next === null) return finish(true);
    return finish;
  }

  function attach(path: string, hooks?: OwnedHooks): OwnedHandle {
    const handle: OwnedHandle = owned.attach(path, {
      ...hooks, postpone: () => staged.has(handle.path()) || !!hooks?.postpone?.(),
    });
    return handle;
  }

  function track(view: SurfaceView) {
    open.add(view);
    return () => { open.delete(view); };
  }

  function holdWrite(path: string, work: Promise<void>) {
    const entry = { path, work };
    inflight.add(entry);
    void work.finally(() => inflight.delete(entry)).catch(() => {});
    return work;
  }

  async function save(which: (path: string) => boolean = () => true) {
    const jobs = [
      ...[...open].filter((view) => which(view.path)).map((view) => view.save()),
      ...[...inflight].filter((entry) => which(entry.path)).map((entry) => entry.work),
    ];
    const [saved] = await Promise.all([owned.save(which), Promise.all(jobs)]);
    return saved;
  }

  function moveAll(change: Change) {
    for (const { path } of owned.snapshot()) owned.rewrite(path, change);
    for (const view of [...open]) view.move?.(change);
  }

  function useCopies(keep: KeepCopy) { keepCopy = keep; }
  const { hold, release, retarget, discard, pending, snapshot } = owned;
  return {
    attach, track, holdWrite, save, move, moveAll, useCopies, reconcile, read, check, load, stageLinks,
    hold, release, retarget, discard, pending, snapshot,
  };
}
