// Canvas and drawing views share a checked writer per path. The disk base belongs
// to every split, so a fresh read must reach all of them before that base advances.
import { listeners } from "./listeners";
import { api } from "./api";
import { createOwnedSaves, type OwnedHandle } from "./ownedSave";
import { pageOwnsDisk } from "./vaultRoot";

type Change = (text: string) => string | null;
type KeepCopy = (path: string, text: string) => true | Promise<boolean>;
type SurfaceView = {
  readonly path: string;
  save(): Promise<void>;
  finishInput?(): void;
  liveText?(): string | undefined;
} & ({ move?: never; replace?: never } | {
  move(change: Change): void;
  replace(text: string, before: string | null): void;
});
interface BoardRead { waiting: { take: (text: string) => void; failed: () => void; key?: string }[] }

// The backend compares bases in editor form but readNote can return CRLF.
const plain = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
const matches = (base: string | null, disk: string) => base !== null && (base === disk || plain(base) === plain(disk));

// Private input can change after a peer snapshot and before a save.
export const surfaceEdits = listeners<[string]>();

// A checked save can finish while rename discovery awaits another file.
// The owner can detach before anyone receives a vault notification.
type Saved = (path: string, text: string, kept?: string) => void;
const saves = new Set<Saved>();
export function onSurfaceSave(listen: Saved) {
  saves.add(listen);
  return () => saves.delete(listen);
}

export function createSurfaceSaves(fileMoves?: (before: string, after: string, models: string[]) => Change | null) {
  const open = new Set<SurfaceView>();
  const inflight = new Set<{ path: string; work: Promise<void> }>();
  const reads = new Map<string, BoardRead>();
  const staged = new Map<string, string>();
  const owned = createOwnedSaves(300, {
    loaded: reconcile,
    postpone: path => staged.has(path),
    settled: resumeReads,
    written(path, text, kept) {
      surfaceEdits.emit(path);
      for (const listen of saves) listen(path, text, kept);
    },
    conflict: (path, disk) => reconcile(path, disk) ? owned.held(path) : null,
  });
  let copier: KeepCopy | null = null;
  const kept = new Map<string, string>();
  const keeping = new Map<string, string>();
  const listeners = new Set<(path: string, text: string) => void>();

  // A watcher can split off the only link while a rename question is
  // open. Once journaled the copy is independent of the original path.
  function onCopy(listen: (path: string, text: string) => void) {
    listeners.add(listen);
    for (const branch of branches) listen(branch.path, branch.text);
    for (const [path, text] of keeping) listen(path, text);
    for (const [path, text] of kept) listen(path, text);
    return () => listeners.delete(listen);
  }

  function keepCopy(path: string, text: string) {
    if (!copier) throw new Error(`No place to keep the unsaved edits of ${path}`);
    const result = copier(path, text);
    surfaceEdits.emit(path);
    for (const listen of listeners) listen(path, text);
    return result;
  }

  function move(path: string, change: Change) {
    owned.rewrite(path, change);
    for (const view of [...open]) if (view.path === path) view.move?.(change);
  }

  // A peer announces accepted link changes before sending any checked
  // writes. Either the watcher or a conflicting save can see the result
  // first. Only an exact change of our own base can advance it in place.
  const expected = new Map<string, Set<Change>>();
  function expectLinks(path: string, change: Change) {
    const changes = expected.get(path) ?? new Set<Change>();
    changes.add(change);
    expected.set(path, changes);
    return async (confirm: boolean) => {
      try {
        // Don't wait for the batched watcher. Finish reconciliation (and
        // expose any divergent branch) before answering the last snapshot.
        if (confirm && owned.base(path) !== null) await new Promise<void>((resolve, reject) => {
          read(path, disk => {
            try {
              if (pageOwnsDisk() && owned.base(path) !== null) reconcile(path, disk);
              resolve();
            } catch (err) { reject(err); }
          }, () => reject(new Error(`Could not verify ${path}`)));
        });
      } finally {
        changes.delete(change);
        if (!changes.size) expected.delete(path);
      }
    };
  }

  // A file-card move can be applied to local edits and history. For any other
  // outside change keep the unsaved version before replacing the open models.
  function reconcile(path: string, disk: string): boolean {
    const base = owned.base(path);
    if (matches(base, disk)) {
      // A sibling may have established this base while another read failed.
      owned.adoptUnread(path, disk);
      return true;
    }
    if (matches(owned.sending(path), disk) || matches(staged.get(path) ?? null, disk)) return true;
    const pending = owned.held(path);
    const models = owned.models(path);
    if (pending !== null) models.push(pending);
    if (base !== null) for (const links of expected.get(path) ?? []) {
      const next = links(base);
      if (next === null) continue;
      // The watcher may coalesce the separate file-card and link writes.
      if (!matches(next, disk)) {
        const cards = fileMoves?.(plain(next), plain(disk), models);
        if (!cards) continue;
        move(path, cards);
      }
      move(path, links);
      owned.setBase(path, disk);
      owned.adoptUnread(path, disk);
      return true;
    }
    const change = base === null ? null : fileMoves?.(plain(base), plain(disk), models);
    if (change) {
      move(path, change);
      owned.setBase(path, disk);
      owned.adoptUnread(path, disk);
      return true;
    }
    // Include text still being typed in a drawing in any conflicted copy.
    for (const view of [...open]) if (view.path === path) view.finishInput?.();
    const held = owned.held(path);
    if (held !== null && kept.get(path) !== held) {
      if (keeping.has(path)) throw new Error(`The unsaved edits of ${path} are still being kept`);
      const done = keepCopy(path, held);
      if (done !== true) {
        // Storage refused the journal record. Until the create lands, keep
        // the edit and the old base so even a concurrent flush stays checked.
        keeping.set(path, held);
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

  function resumeReads(path: string) {
    const waiting = reads.get(path);
    if (!waiting) return;
    // A reply sent before a checked write (including a refused one)
    // must not race this fresh read of the surviving file.
    const request = { waiting: waiting.waiting };
    reads.set(path, request);
    sendRead(path, request);
  }

  function sendRead(path: string, request: BoardRead): void {
    if (staged.has(path) || owned.sending(path) !== null) return;
    const at = owned.published(path);
    void api.readNote(path).then((text) => {
      if (reads.get(path) !== request) return;
      if (owned.sending(path) !== null) return;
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

  function cardsUnchanged(path: string, text: string) {
    // The file may have been redirected before the move. The scan
    // could be stale, so use the shared read ordering for adoption.
    const base = owned.base(path);
    if (base !== null && !matches(base, text)) check(path);
  }

  // File cards follow immediately in memory. A successful versioned
  // write confirms the actual result even without a watcher. Otherwise
  // changing the card back to the old path looks like an echo of the base.
  function cardsWritten(path: string, text: string) {
    if (staged.has(path) || owned.sending(path) !== null) return check(path);
    if (owned.base(path) !== null) reconcile(path, text.replace(/^\uFEFF/, ""));
    resumeReads(path);
  }

  function load(handle: OwnedHandle, take: (text: string) => void, failed: () => void) {
    const adopt = (text: string) => {
      handle.setBase(text);
      take(text);
    };
    if (handle.dirty) return adopt(handle.text());
    const path = handle.path();
    read(path, (text) => {
      if (handle.path() !== path || !pageOwnsDisk()) return;
      adopt(handle.dirty ? handle.text() : text);
    }, failed);
  }

  // Keep a proposed echo separate from the actual save base. Delay new saves
  // and re-read any outstanding watcher/first reads after the attempt settles.
  function stageLinks(path: string, disk: string, next: string | null, change: Change, acceptPending?: (text: string | null) => boolean) {
    if (staged.has(path) || owned.sending(path) !== null) throw new Error(`Already updating links in ${path}`);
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
        const held = owned.held(path);
        if (acceptPending && !acceptPending(held)) {
          // The edit acquired an unsafe link during the write. Keep it
          // intact and reconcile any disk change as an outside edit.
          if (next !== null) reconcile(path, next);
          return;
        }
        move(path, change);
        if (next !== null && matches(owned.base(path), disk)) owned.setBase(path, next);
      } finally {
        resumeReads(path);
      }
    };
    if (next === null) return finish(true);
    return finish;
  }

  // A refused journal entry is still an outstanding edit. Retain the
  // actual branch until creation succeeds, including across a failed flush.
  type Branch = { path: string; text: string; work?: Promise<boolean> };
  const branches = new Set<Branch>();
  function preserve(branch: Branch): true | Promise<boolean> {
    if (branch.work) return branch.work;
    const result = keepCopy(branch.path, branch.text);
    if (result === true) {
      branches.delete(branch);
      return true;
    }
    branches.add(branch);
    return branch.work = result.catch(() => false).then(ok => {
      if (ok) branches.delete(branch);
      else branch.work = undefined;
      return ok;
    });
  }

  // A drawing is a whole scene. Unlike a canvas patch, an edit on an older
  // split cannot be applied to its sibling's pending snapshot. Keep that
  // branch separately, including when endLive commits it during replacement.
  function commitScene(handle: OwnedHandle, before: string, next: string): string {
    const path = handle.path();
    const shared = handle.dirty ? handle.text() : handle.base;
    if (shared === null) throw new Error(`Cannot edit unread drawing ${path}`);
    if (!matches(before, shared) && !matches(next, shared)) {
      preserve({ path, text: next });
      return shared;
    }
    handle.setText(next);
    handle.touch();
    return next;
  }

  // The active drawing textarea is still a preview. Reading it must
  // neither close the editor nor commit an unfinished gesture.
  function liveTexts() {
    return [...open].flatMap(view => {
      const text = view.liveText?.();
      return text ? [{ path: view.path, text }] : [];
    });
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
    const copies = await Promise.all([...branches].filter(b => which(b.path)).map(preserve));
    return saved && copies.every(Boolean);
  }

  function moveAll(change: Change) {
    for (const { path } of owned.snapshot()) owned.rewrite(path, change);
    for (const view of [...open]) view.move?.(change);
  }

  function useCopies(keep: KeepCopy) { copier = keep; }
  const { attach, hold, release, retarget, discard, snapshot } = owned;
  function pending(which: (path: string) => boolean = () => true) {
    return owned.pending(which) || [...branches].some(b => which(b.path));
  }
  return {
    attach, track, holdWrite, save, commitScene, cardsUnchanged, cardsWritten, move, moveAll, useCopies, reconcile, read, check, load, stageLinks, expectLinks,
    hold, release, retarget, discard, pending, snapshot, onCopy, keepCopy, liveTexts, sending: owned.sending,
  };
}
