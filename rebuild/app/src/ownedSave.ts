// One debounced writer per canvas or drawing path. Closing the tab drops the
// view, not the unsaved text: the writer stays until the bytes land or the
// file is deleted. A second view of the same path adopts that writer.
// The view that last edited owns the snapshot a flush writes.

import { fileSave, type FileSave } from "./fileSave";
import { drainAllows, pathHeld, popPathHold, pushPathHold } from "./holdDrain";
import { writesSealed } from "./saveSeal";
import { bumpPathGen, markLanded, sourceVault } from "./vaultRoot";
import { changedSinceRead, keptOtherVersion, writeVaultNote } from "./vaultWrite";

interface ViewHooks {
  begin: ((text: string) => void) | null;
  onWrote: ((text: string) => void) | null;
  postpone: () => boolean;
  /** Latest text to store before a flush. Null leaves the slot alone. */
  prepare: () => string | null;
  /** A clean sibling copies the saved text into its own model. The writer does not. */
  adopt: ((text: string) => void) | null;
  gen: number;
  loaded: boolean;
  current?: () => string | null;
}

interface Owner {
  slot: { path: string; text: string };
  disk: FileSave;
  stack: ViewHooks[];
  dropped: boolean;
  /** The view that last edited. Its prepare wins over a sibling opened later. */
  editor: ViewHooks | null;
  /** Generation of the last edit on this path, on the page's path clock (S1208 SK review r7). */
  gen: number;
  /** Generation of the first edit the unsaved or saved text holds; null once it was dropped. */
  since: number | null;
  echoing: boolean;
  /** Checked saves: the text on disk the unsaved text is based on; null when not known. */
  base: string | null;
  /** How many of this path's writes have landed: a read begun before one may be older than it. */
  published: number;
  /** The text a write of this path is sending now, or null. */
  sending: string | null;
}

/**
 * Saves that replace only the text they were based on (S1208 SK review r3, canvases). A write
 * names the owner's base; the backend refuses it when the file holds other text, and `conflict`
 * is given that text. It returns the text to write over it instead, or null when there is nothing
 * to write (it kept the unsaved text elsewhere and dropped it). It may set the base.
 */
export interface CheckedSaves {
  /** A new split read the disk while siblings already had a base. */
  loaded?(path: string, disk: string): void;
  settled?(path: string): void;
  written?(path: string, text: string, kept?: string): void;
  postpone?(path: string): boolean;
  conflict(path: string, disk: string, text: string): string | null;
}

export interface OwnedHooks {
  /** Last model this split took or committed. Null until it can edit. */
  current?: () => string | null;
  /** Runs at the start of a write, before the request is sent. */
  begin?: (text: string) => void;
  /** Runs after the write succeeds, still inside that write. */
  onWrote?: (text: string) => void;
  postpone?: () => boolean;
  prepare?: () => string | null;
  /** Apply a sibling's saved text to this view's own model. Do not mark it dirty. */
  adopt?: (text: string) => void;
}

export interface OwnedHandle {
  path(): string;
  text(): string;
  setText(text: string): void;
  touch(): void;
  flush(): Promise<boolean>;
  /** Forget pending edits. An external change uses this; a close does not. */
  drop(): void;
  /** This view is gone. Dirty text stays owned until it saves or is discarded. */
  detach(): void;
  readonly dirty: boolean;
  /** True while this path's write is telling the vault, so a sibling does not drop a newer edit. */
  readonly echoing: boolean;
  /** Checked saves: the view read this text from disk while it had nothing unsaved. */
  setBase(text: string): void;
  readonly base: string | null;
  /** How many of this path's writes have landed (S1208 SK review r4). */
  readonly published: number;
}

export interface OwnedSaves {
  attach(path: string, hooks?: OwnedHooks): OwnedHandle;
  save(which?: (path: string) => boolean): Promise<boolean>;
  hold(under: (path: string) => boolean): void;
  release(under: (path: string) => boolean): void;
  retarget(under: (path: string) => boolean, swap: (path: string) => string): void;
  discard(under: (path: string) => boolean): void;
  pending(which?: (path: string) => boolean): boolean;
  snapshot(): { path: string; text: string; gen: number; base?: string }[];
  /** Change a path's unsaved text in place (null: no change). False when it has none. */
  rewrite(path: string, change: (text: string) => string | null): boolean;
  /** Checked saves: the disk text the path's owner is based on, and setting it. */
  base(path: string): string | null;
  setBase(path: string, text: string): void;
  models(path: string): string[];
  adoptUnread(path: string, disk: string): void;
  /** Forget a path's unsaved text (it was kept elsewhere). */
  drop(path: string): void;
  /** The path's unsaved text, or null. */
  held(path: string): string | null;
  /** The text a write of the path is sending now, or null (S1208 SK review r4). */
  sending(path: string): string | null;
  /** How many of this page's saves of the board at `path` have landed (S1208 SK review r5). */
  published(path: string): number;
}

function editorHook(owner: Owner): ViewHooks | null {
  if (owner.editor && owner.stack.includes(owner.editor)) return owner.editor;
  // The editing view left. Keep the snapshot it stored; a sibling must not replace it.
  if (owner.editor) return null;
  return owner.stack.at(-1) ?? null;
}

export function createOwnedSaves(delay: number, checked?: CheckedSaves): OwnedSaves {
  const owners = new Map<string, Owner>();
  const holds: Array<(path: string) => boolean> = [];

  function make(path: string): Owner {
    const slot = { path, text: "" };
    const owner: Owner = {
      slot,
      disk: null as unknown as FileSave,
      stack: [],
      dropped: false,
      editor: null,
      gen: 0,
      since: null,
      echoing: false,
      base: null,
      published: 0,
      sending: null,
    };
    owner.disk = fileSave({
      delay,
      text: () => slot.text,
      postpone: () => writesSealed() || !!checked?.postpone?.(slot.path)
        || (!drainAllows(slot.path) && (pathHeld(slot.path) || holds.some((under) => under(slot.path))))
        || (editorHook(owner)?.postpone() ?? false),
      write: async (text) => {
        try { await write(text); }
        finally { checked?.settled?.(slot.path); }
      },
      onError: (err) => console.error(`Could not save ${slot.path}`, err),
    });
    owners.set(path, owner);
    return owner;

    async function write(text: string) {
      const source = sourceVault();
      // The slot outlives its editor. Compare peers with the generation of
      // the bytes being sent, even when that editor has already detached.
      let hook = editorHook(owner), textGen = owner.gen, since = owner.since;
      let kept: string | undefined;
      hook?.begin?.(text);
      for (let tries = 0; ; tries++) {
        const base = checked ? owner.base : null;
        if (checked && base === null) throw new Error(`Cannot save unread file ${slot.path}`);
        let status: "queued" | "sent";
        try {
          owner.sending = text;
          status = await writeVaultNote(slot.path, text, undefined, textGen, source, undefined, undefined, undefined, base ?? undefined);
        } catch (err) {
          owner.sending = null;
          // Ours landed; the backend kept the version it displaced as a conflicted copy.
          const copy = base === null ? null : keptOtherVersion(err);
          if (copy !== null) {
            kept = copy;
            status = "sent";
          } else {
            const disk = base === null ? null : changedSinceRead(err);
            if (disk === null || tries >= 2 || !checked) throw err;
            const next = checked.conflict(slot.path, disk, text);
            if (next === null) return;
            // Reconciliation can rebase a newer edit made during the attempt.
            text = next;
            hook = editorHook(owner);
            textGen = owner.gen;
            since = owner.since;
            continue;
          }
        }
        owner.sending = null;
        if (status !== "sent") throw new Error("sealed");
        break;
      }
      if (checked) owner.base = text;
      // Evidence for the handoff: a record of an edit in this span is on disk (review r7).
      if (since !== null && since === owner.since) markLanded(slot.path, since, textGen);
      owner.published++;
      checked?.written?.(slot.path, text, kept);
      owner.echoing = true;
      try {
        // Clean siblings take the saved model. A newer dirty sibling keeps its own.
        for (const peer of owner.stack) {
          if (peer === hook) continue;
          if (peer.gen > textGen) continue;
          if (peer.adopt) {
            peer.adopt(text);
            peer.loaded = true;
          }
        }
        hook?.onWrote?.(text);
      } finally { owner.echoing = false; }
    }
  }

  async function flushOwner(owner: Owner): Promise<boolean> {
    const hook = editorHook(owner);
    if (hook && (hook.current ? hook.current() !== null : hook.loaded)) {
      const prepared = hook.prepare() ?? null;
      if (prepared !== null && prepared !== owner.slot.text) {
        owner.slot.text = prepared;
        if (!owner.disk.dirty) owner.disk.touch();
      }
    }
    return owner.disk.flush();
  }

  return {
    attach(path, hooks = {}) {
      const found = owners.get(path);
      const owner = found && !found.dropped ? found : make(path);
      const mine: ViewHooks = {
        begin: hooks.begin ?? null,
        onWrote: hooks.onWrote ?? null,
        postpone: hooks.postpone ?? (() => false),
        prepare: hooks.prepare ?? (() => null),
        adopt: hooks.adopt ?? null,
        gen: 0,
        loaded: !checked,
        current: hooks.current,
      };
      owner.stack.push(mine);
      // A watcher can rebuild a split after its own first read failed. A
      // sibling's base alone says nothing about this split's readiness.
      const ready = () => !owner.dropped && (!checked || (owner.base !== null
        && (mine.current ? mine.current() !== null : mine.loaded)));
      const edited = () => {
        mine.gen = owner.gen = bumpPathGen(owner.slot.path);
        owner.since ??= owner.gen;
        owner.editor = mine;
      };
      return {
        path: () => owner.slot.path,
        text: () => owner.slot.text,
        setText: (text) => { if (ready()) { owner.slot.text = text; edited(); } },
        touch: () => { if (ready()) { edited(); owner.disk.touch(); } },
        flush: () => flushOwner(owner),
        drop: () => { owner.disk.drop(); owner.since = null; },
        detach() {
          if (owner.dropped) return;
          const at = owner.stack.lastIndexOf(mine);
          if (at >= 0) owner.stack.splice(at, 1);
          if (owner.stack.length > 0) return;
          // A failed write stays owned. A clean one leaves once its chain settles.
          void owner.disk.flush().finally(() => {
            if (owner.dropped || owner.stack.length > 0 || owner.disk.dirty) return;
            if (owners.get(owner.slot.path) === owner) owners.delete(owner.slot.path);
          });
        },
        get dirty() { return owner.disk.dirty; },
        get echoing() { return owner.echoing; },
        setBase(text) {
          if (owner.dropped) return;
          if (owner.disk.dirty) {
            if (text === owner.slot.text && owner.base !== null) mine.loaded = true;
            return;
          }
          mine.loaded = true;
          if (checked?.loaded && owner.base !== null) checked.loaded(owner.slot.path, text);
          else owner.base = text;
        },
        get base() { return owner.base; },
        get published() { return owner.published; },
      };
    },

    async save(which = () => true) {
      const list = [...owners.values()].filter((owner) => !owner.dropped && which(owner.slot.path));
      const results = await Promise.all(list.map((owner) => flushOwner(owner)));
      return results.every(Boolean);
    },

    hold(under) { holds.push(under); pushPathHold(under); },

    release(under) {
      const at = holds.lastIndexOf(under);
      if (at >= 0) holds.splice(at, 1);
      popPathHold(under);
    },

    retarget(under, swap) {
      for (const [path, owner] of [...owners]) {
        if (owner.dropped || !under(path)) continue;
        owners.delete(path);
        owner.slot.path = swap(path);
        const prev = owners.get(owner.slot.path);
        if (prev && prev !== owner) {
          prev.dropped = true;
          prev.disk.drop();
          prev.stack.length = 0;
        }
        owners.set(owner.slot.path, owner);
      }
    },

    discard(under) {
      for (const [path, owner] of [...owners]) {
        if (!under(path)) continue;
        owner.dropped = true;
        owner.disk.drop();
        owner.stack.length = 0;
        owner.editor = null;
        owners.delete(path);
      }
    },

    pending(which = () => true) {
      return [...owners.values()].some((owner) => !owner.dropped && which(owner.slot.path) && owner.disk.dirty);
    },

    rewrite(path, change) {
      const owner = owners.get(path);
      if (!owner || owner.dropped || !owner.disk.dirty) return false;
      const next = change(owner.slot.text);
      if (next !== null) owner.slot.text = next;
      return true;
    },

    base(path) {
      const owner = owners.get(path);
      return owner && !owner.dropped ? owner.base : null;
    },

    setBase(path, text) {
      const owner = owners.get(path);
      if (owner && !owner.dropped) owner.base = text;
    },

    models(path) {
      return owners.get(path)?.stack.flatMap(peer => peer.current?.() ?? []) ?? [];
    },

    adoptUnread(path, disk) {
      const owner = owners.get(path);
      if (!owner) return;
      for (const peer of owner.stack) {
        if (peer.loaded || !peer.adopt || peer.current?.() != null) continue;
        peer.adopt(owner.disk.dirty ? owner.slot.text : disk);
        peer.loaded = true;
      }
    },

    drop(path) {
      const owner = owners.get(path);
      if (owner && !owner.dropped) { owner.disk.drop(); owner.since = null; }
    },

    sending(path) {
      const owner = owners.get(path);
      return owner && !owner.dropped ? owner.sending : null;
    },

    published(path) {
      const owner = owners.get(path);
      return owner && !owner.dropped ? owner.published : 0;
    },

    held(path) {
      const owner = owners.get(path);
      return owner && !owner.dropped && owner.disk.dirty ? owner.slot.text : null;
    },

    snapshot() {
      const out: { path: string; text: string; gen: number; base?: string }[] = [];
      for (const owner of owners.values()) {
        if (owner.dropped || !owner.disk.dirty) continue;
        // A checked save hands off its base with it (S1208 SK review r4), so a replay after a
        // quit or a vault switch is checked against the same board.
        out.push({ path: owner.slot.path, text: owner.slot.text, gen: owner.gen, ...(checked && owner.base !== null ? { base: owner.base } : {}) });
      }
      return out;
    },
  };
}
