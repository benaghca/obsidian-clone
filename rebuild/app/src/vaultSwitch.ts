// Switching vaults changes the backend root for every window. Pending saves
// have to land in the old vault, and a seal is bound to that one attempt.
// An edit that arrives after the seal rolls the root back so the bytes stay
// on the vault they belong to. Pop-out windows share the root, so they flush
// and seal for the same attempt before the switch too.
//
// Accepted multi-step work (a rename's link updates, S1208 RA review r10, r11) is pending too.
// The window that starts the switch waits up to WORK_WAIT_MS for its own tracked work before it
// flushes. Another window does not wait (the starter gives it PEER_WAIT_MS to answer): with
// tracked work running it refuses at once and names the work, which the starter's refusal
// repeats. A link update is not accepted while a window is sealed: the question refuses
// "Update" and says why, and an update that meets a seal anyway is cancelled with a notice
// before it writes anything (links/update.ts), so a reload never stops one half done.
//
// A property's date is written only once its field is left (S1208 RY integration review int4), and an
// inactive window's field keeps its focus. Every window leaves it before it flushes. The user can go on
// editing while the new vault opens; then each window shuts its edit gate, leaving the focused field, for
// its last check and until it reloads. A Bases cell's write is in no record a reload keeps, so one still
// running, or failed, holds the switch, and at the reload itself the page. The window that starts the
// switch can ask to discard failed ones.

import { isTauri } from "./api";
import { type FailedSave, keptFailures, pendingWork, retryFailedSaves, workPending, workSettled } from "./editGate";
import { canvasesPending, saveCanvases } from "./canvas/pending";
import { drawingsPending, saveDrawings } from "./drawing/pending";
import { sealWrites, unsealWrites, writesSealed } from "./saveSeal";
import { settings } from "./settings/store";
import { backendRoot, setBackendRoot, setPageVault } from "./vaultRoot";
import { flushHandoff, handoffInFlight, handoffPending, preserveAccepted, vaultQuiet } from "./vaultWrite";

const BARRIER = "grove-save-barrier";
const ACK = "grove-save-ack";
const THAW = "grove-save-thaw";
const CONFIRM = "grove-save-confirm";
const CONFIRM_ACK = "grove-save-confirm-ack";
const RELOAD = "grove-save-reload";
const PEER_WAIT_MS = 2_000;
/** How long a window waits for its tracked work before it flushes for a switch. */
const WORK_WAIT_MS = 10_000;
/** How long a peer waits for the work its own flush started (a date left): it answers before the starter gives up. */
const PEER_WORK_WAIT_MS = 1_500;
/** A peer's edit gate opens again after this, should neither RELOAD nor THAW come (the starter is gone). */
const PEER_FREEZE_MS = 10_000;

export interface EventBus {
  listen(event: string, handler: (payload: unknown) => void): Promise<() => void>;
  emit(event: string, payload?: unknown): Promise<void>;
}

export interface SaveBarrier {
  flushNotes(): Promise<boolean>;
  dirty(): boolean;
  reload(): void;
  warn?(message: string, err?: unknown): void;
  /** Leave a date field being typed in, so its write starts before the flush. */
  finishDates?(): void;
  /** Leave the focused field and take no more edits, until the returned function is called. */
  freeze?(): () => void;
}

export interface VaultSwitchDeps extends SaveBarrier {
  open(path: string, create: boolean): Promise<{ path: string; name: string }>;
  /**
   * Put the backend's own root (`vault()`) back after a rejected switch: that exact folder, never
   * the request's normalization (its text can equal the root's and still have meant another).
   * Without it, `open(root, false)`.
   */
  restore?(path: string): Promise<{ path: string; name: string }>;
  /** Ask whether to switch without these failed saves, each told in words. Without it, they hold the switch. */
  discard?(problems: string[]): Promise<boolean>;
  /** Backend root before open, so a rejected switch can put that vault back. */
  vault?: () => string;
}

export interface SwitchIo {
  bus: EventBus;
  /** Labels of the other windows that must acknowledge the barrier. */
  others: string[];
  self: string;
  /** Windows that still exist. A missing label has gone away and must not be waited on. */
  listWindows?: () => Promise<string[]>;
}

interface SealHooks {
  seal(): void;
  unseal(): void;
  sealed(): boolean;
}

interface BarrierBody {
  id?: string;
  from?: string;
  label?: string;
  ok?: boolean;
  /** Vault the bytes belong to. Peers preserve into this id before they reload. */
  vault?: string;
  /** A refusing peer's tracked work still running, named for the starter's notice. */
  work?: string[];
  /** A refusing peer's failed saves, told in words. */
  failed?: string[];
}

/** What refusing peers named, for the starter's notice. */
interface PeerNotes { work: string[]; failed: string[] }

/** In-memory bus for tests. Listeners are registered before the returned promise resolves. */
export function localSaveBus(): EventBus {
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  return {
    listen(event, handler) {
      let set = handlers.get(event);
      if (!set) handlers.set(event, set = new Set());
      set.add(handler);
      return Promise.resolve(() => set!.delete(handler));
    },
    emit(event, payload) {
      for (const handler of [...(handlers.get(event) ?? [])]) handler(payload);
      return Promise.resolve();
    },
  };
}

export function savesPending(notes: { hasUnsaved(): boolean }): boolean {
  return notes.hasUnsaved() || canvasesPending() || drawingsPending() || settings.hasUnsaved() || handoffPending();
}

function bodyOf(payload: unknown): BarrierBody {
  return payload && typeof payload === "object" ? payload as BarrierBody : {};
}

/** Let tracked work finish first, for a while: what it writes is then flushed with the rest. */
async function settleWork(ms: number): Promise<void> {
  if (!workPending()) return;
  let timer = 0;
  await Promise.race([workSettled(), new Promise<void>((resolve) => { timer = window.setTimeout(resolve, ms); })]);
  window.clearTimeout(timer);
}

/**
 * Vault quiet (every write and replay this page sent has settled), waited for at most
 * QUIET_WAIT_MS (S1208 RA review r17): a backend call that never answers must not hold the switch
 * forever. False when it is still not quiet; the replay's record stays queued or in flight.
 */
const QUIET_WAIT_MS = 10_000;
async function quietWithin(): Promise<boolean> {
  return (await inTime(vaultQuiet())).done;
}

/**
 * `work` the switch waits for, at most QUIET_WAIT_MS (review r18): a flush or a replay it starts
 * itself is bounded like the quiet waits. Not done in time: it goes on, and the switch refuses.
 */
async function inTime<T>(work: Promise<T>): Promise<{ done: boolean; value?: T }> {
  let timer = 0;
  let out: { done: boolean; value?: T } = { done: false };
  await Promise.race([
    work.then((value) => { out = { done: true, value }; }),
    new Promise<void>((resolve) => { timer = window.setTimeout(resolve, QUIET_WAIT_MS); }),
  ]);
  window.clearTimeout(timer);
  return out;
}

const inWords = (failure: FailedSave) => failure.reason ?? `${failure.label()} could not be saved`;
const NONE: ReadonlySet<FailedSave> = new Set();
/** The failed saves that hold a switch: all but those the user chose to discard for it. */
const failuresLeft = (discarded = NONE) => keptFailures().filter((failure) => !discarded.has(failure));

/** The switch's refusal, naming tracked work that still runs and failed saves, here or in another window. */
function pendingMessage(create: boolean, peers?: PeerNotes, discarded = NONE): string {
  const work = pendingWork();
  const verb = create ? "create" : "open";
  if (work.length) return `Could not ${verb} vault while Grove is still updating ${work.join(", ")}`;
  if (peers?.work.length) return `Could not ${verb} vault while another window is still updating ${peers.work.join(", ")}`;
  const failed = failuresLeft(discarded);
  if (failed.length) return `Could not ${verb} vault: ${failed.map(inWords).join("; ")}`;
  if (peers?.failed.length) return `Could not ${verb} vault: ${peerFailed(peers)}`;
  return `Could not ${verb} vault while a save is still pending`;
}
const peerFailed = (peers: PeerNotes) => `in another window, ${peers.failed.join("; ")}. Set it again there, or close that window to discard it`;

/** A peer's answer: what holds it, named for the starter. */
const answer = (id: string, label: string, ok: boolean): BarrierBody => ({
  id, label, ok,
  ...(workPending() ? { work: pendingWork() } : {}),
  ...(!ok && keptFailures().length ? { failed: keptFailures().map(inWords) } : {}),
});

async function flushLocal(deps: SaveBarrier, workWait = WORK_WAIT_MS): Promise<boolean> {
  deps.finishDates?.();
  await settleWork(workWait);
  await retryFailedSaves();
  const [notes, canvases, drawings, prefs] = await Promise.all([
    deps.flushNotes().then((ok) => ok !== false, () => false),
    saveCanvases().then((ok) => ok !== false, () => false),
    saveDrawings().then((ok) => ok !== false, () => false),
    settings.flush().then((ok) => ok !== false, () => false),
  ]);
  return notes && canvases && drawings && prefs;
}

/**
 * Accepted work that lives in this page only, so its reload would drop it: tracked work still running (a
 * Bases cell's write) or a save that failed, whether trying again could save it or not (S1208 RY int4).
 */
function onlyHere(discarded = NONE): boolean {
  return workPending() || failuresLeft(discarded).length > 0;
}

function stillDirty(deps: SaveBarrier, also?: string, discarded = NONE): boolean {
  // A queue for the vault we are leaving still counts, even after open has moved the root.
  return deps.dirty()
    || onlyHere(discarded)
    // A replay still waiting for the backend (or its collision check) is not in the queues.
    || handoffInFlight()
    || handoffPending(backendRoot())
    || (!!also && also !== backendRoot() && handoffPending(also));
}

/** Shut the edit gate for the last check. Null when that failed: then nothing is known to be saved. */
function shutEdits(deps: SaveBarrier): (() => void) | null {
  try {
    return deps.freeze?.() ?? (() => {});
  } catch (err) {
    console.error("Could not freeze editing for the vault switch", err);
    return null;
  }
}

async function emitReload(io: SwitchIo, id: string, vault: string): Promise<void> {
  try { await io.bus.emit(RELOAD, { id, from: io.self, vault }); } catch { /* this page still reloads */ }
}

async function restoreRoot(deps: VaultSwitchDeps, oldRoot: string): Promise<boolean> {
  if (!oldRoot) return false;
  try {
    const info = await (deps.restore ? deps.restore(oldRoot) : deps.open(oldRoot, false));
    setBackendRoot(info.path || oldRoot);
    return true;
  } catch {
    return false;
  }
}

/**
 * One switcher. Two windows each have their own, so a thaw in one realm
 * cannot pretend to cancel a seal in the other. Tests build a second one.
 */
export function createVaultCoordinator(hooks: SealHooks) {
  let switching = false;
  let lost = false;
  let sealedFor: string | null = null;
  let ourId = "";
  const cancelled = new Set<string>();
  // As a peer: the shut edit gate of the switch it confirmed, until that reloads, thaws or goes quiet.
  let thawPeer = () => {};

  function freezePeer(deps: SaveBarrier): boolean {
    thawPeer();
    const thaw = shutEdits(deps);
    if (!thaw) return false;
    const timer = window.setTimeout(() => thawPeer(), PEER_FREEZE_MS);
    thawPeer = () => {
      thawPeer = () => {};
      window.clearTimeout(timer);
      thaw();
    };
    return true;
  }

  function newId(): string {
    return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function seal(id: string) {
    sealedFor = id;
    hooks.seal();
  }

  /** Only the attempt that sealed can lift it. A lost race stays sealed for the winner. */
  function unseal(id: string) {
    if (sealedFor && sealedFor !== id) return;
    sealedFor = null;
    hooks.unseal();
  }

  function thawPeers(io: SwitchIo, id: string): Promise<void> {
    return io.bus.emit(THAW, { id, from: io.self }).then(() => {}, () => {});
  }

  function waitFor(io: SwitchIo, id: string, reply: string, request: string, cancelOnFail: boolean, refused?: (body: BarrierBody) => void): Promise<boolean> {
    if (!io.others.length) return Promise.resolve(true);
    const pending = new Set(io.others);
    let settled = false;
    let timer = 0;
    let stop = () => {};
    let resolveFinish!: (ok: boolean) => void;
    const done = new Promise<boolean>((resolve) => { resolveFinish = resolve; });
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (!ok && cancelOnFail) cancelled.add(id);
      clearTimeout(timer);
      stop();
      resolveFinish(ok);
    };
    return io.bus.listen(reply, (payload) => {
      const body = bodyOf(payload);
      if (body.id !== id || !body.label || !pending.has(body.label)) return;
      if (!body.ok) {
        refused?.(body);
        finish(false);
        return;
      }
      pending.delete(body.label);
      if (!pending.size) finish(true);
    }).then((unlisten) => {
      stop = unlisten;
      timer = window.setTimeout(() => finish(false), PEER_WAIT_MS);
      return io.bus.emit(request, { id, from: io.self }).then(() => done, () => { finish(false); return false; });
    });
  }

  /** Pop-out (and the main window) answer a switch started somewhere else. */
  async function install(deps: SaveBarrier, io?: Pick<SwitchIo, "bus" | "self">): Promise<void> {
    const bus = io?.bus ?? (await defaultBus());
    if (!bus) return;
    const self = io?.self ?? (await selfLabel());
    await bus.listen(BARRIER, (payload) => {
      const body = bodyOf(payload);
      if (!body.id || body.from === self) return;
      const id = body.id;
      // Two windows can start a switch together. The smaller id goes ahead.
      // The other becomes a peer of that id and must not open a second root.
      if (ourId && id !== ourId && switching) {
        if (id < ourId) lost = true;
        else {
          void bus.emit(ACK, { id, label: self, ok: false });
          return;
        }
      }
      // Tracked work here: the starter will not wait for it, so refuse now and say why.
      if (workPending()) {
        void bus.emit(ACK, { id, label: self, ok: false, work: pendingWork() });
        return;
      }
      void (async () => {
        // A date left by this flush is written first; work that ran before it was refused above.
        const clean = await flushLocal(deps, PEER_WORK_WAIT_MS);
        // The thaw may have arrived while this flush was still running.
        if (cancelled.has(id)) {
          await bus.emit(ACK, { id, label: self, ok: false });
          return;
        }
        const ok = clean && !stillDirty(deps);
        if (ok) seal(id);
        await bus.emit(ACK, answer(id, self, ok));
      })();
    });
    await bus.listen(THAW, (payload) => {
      const body = bodyOf(payload);
      if (body.id) cancelled.add(body.id);
      if (body.from === self) return;
      if (body.id && sealedFor === body.id) {
        unseal(body.id);
        thawPeer();
        // What was queued while sealed (a cell's write, a date left at the last check) goes to disk now: this
        // window's queue is its own, and nothing else sends it.
        void flushHandoff().catch(() => {});
      }
    });
    await bus.listen(CONFIRM, (payload) => {
      const body = bodyOf(payload);
      if (!body.id || body.from === self) return;
      // No edit from here to the reload. A date still focused is left: its write is then running, so this refuses.
      const ok = !cancelled.has(body.id) && freezePeer(deps) && !stillDirty(deps);
      if (!ok) thawPeer();
      void bus.emit(CONFIRM_ACK, answer(body.id, self, ok));
    });
    // Preserve first, then reload, with no await between. A keystroke that
    // landed after CONFIRM_ACK is still in the editors at this moment.
    await bus.listen(RELOAD, (payload) => {
      const body = bodyOf(payload);
      if (body.from === self) return;
      // The gate may have opened again (PEER_FREEZE_MS): a field focused since is left before the check.
      const frozen = freezePeer(deps);
      // A missed acknowledge keeps this page. Reloading would drop the only copy.
      // No vault id means there is nothing to store. A failed acknowledge keeps the page.
      const kept = !body.vault || preserveAccepted(body.vault);
      // Nor does the record hold a cell's write or failed save that came after the last acknowledgement.
      if (!frozen || !kept || onlyHere()) {
        thawPeer();
        const what = [...pendingWork(), ...keptFailures().map((failure) => failure.label())].join(", ") || "some changes";
        deps.warn?.(`This window still shows the old vault: ${what} could not be saved before the vault changed. Copy what you need, then close the window`);
        return;
      }
      deps.reload();
    });
  }

  async function rollback(peers: SwitchIo, id: string, deps: VaultSwitchDeps, oldRoot: string, warn: (message: string, err?: unknown) => void, create: boolean, notes?: PeerNotes): Promise<boolean> {
    const restored = await restoreRoot(deps, oldRoot);
    if (restored) {
      unseal(id);
      await thawPeers(peers, id);
      await flushLocal(deps);
      await flushHandoff();
      warn(pendingMessage(create, notes));
      return false;
    }
    // The new root is already open and the old one did not come back.
    // Stay sealed. Do not reload and do not write: the bytes are in the
    // durable handoff and the editors, and a write now would land on the new vault.
    preserveAccepted(oldRoot);
    warn(pendingMessage(create, notes));
    return false;
  }

  /** Store the old vault's accepted bytes. False keeps the page and does not tell peers to reload. */
  async function reloadPreserved(peers: SwitchIo, id: string, deps: VaultSwitchDeps, oldRoot: string, discarded: ReadonlySet<FailedSave>): Promise<boolean> {
    if (oldRoot && !preserveAccepted(oldRoot)) return false;
    await emitReload(peers, id, oldRoot);
    if (oldRoot && !preserveAccepted(oldRoot)) return false;
    // A cell's write or failed save that came while the peers were told is in no record: the page stays.
    if (onlyHere(discarded)) return false;
    deps.reload();
    return true;
  }

  /**
   * Flush the old vault, agree with other windows, seal, then open.
   * An edit accepted after the seal puts the old root back and is written
   * there. A failed save never opens. There is no notice.
   */
  async function commit(path: string, create: boolean, deps: VaultSwitchDeps, io?: SwitchIo): Promise<boolean> {
    if (switching || hooks.sealed()) return false;
    switching = true;
    lost = false;
    ourId = newId();
    const id = ourId;
    let opened = false;
    let peers: SwitchIo | null = null;
    let oldRoot = "";
    let discarded = NONE;
    let thaw = () => {};
    const warn = (message: string, err?: unknown) => deps.warn?.(message, err);
    try {
      oldRoot = deps.vault?.() ?? backendRoot();
      // The page keeps this identity until it actually reloads. open() may move the backend first.
      if (oldRoot) {
        setPageVault(oldRoot);
        setBackendRoot(oldRoot);
      }
      if (!(await quietWithin())) {
        warn(pendingMessage(create));
        return false;
      }
      // A previous attempt can leave a queue. Drain it before treating it as a reason to abort.
      if (handoffPending(backendRoot())) {
        const drained = await inTime(flushHandoff());
        if (!drained.done || !drained.value) {
          warn(pendingMessage(create));
          return false;
        }
      }
      const local = await inTime(flushLocal(deps));
      if (lost) return false;
      // What trying again didn't save is the user's to give up, and only for this switch: refused later on,
      // it is still kept. The question isn't bounded, and anything unsaved since is checked below.
      const failed = local.done ? keptFailures() : [];
      if (failed.length && deps.discard) {
        if (!(await deps.discard(failed.map(inWords)))) return false;
        discarded = new Set(failed);
        if (lost) return false;
      }
      if (!local.done || !local.value || stillDirty(deps, oldRoot, discarded)) {
        warn(pendingMessage(create, undefined, discarded));
        return false;
      }
      peers = io ?? (await switchIo());
      if (!peers) {
        warn("Could not list windows before switching vaults");
        return false;
      }
      // Peers flush where this seal is not visible yet. Seal only once they
      // agree, and before open, so a timer here cannot write the new root.
      const notes: PeerNotes = { work: [], failed: [] };
      const noted = (body: BarrierBody) => { for (const kind of ["work", "failed"] as const) for (const w of body[kind] ?? []) if (!notes[kind].includes(w)) notes[kind].push(w); };
      const agreed = await waitFor(peers, id, ACK, BARRIER, true, noted);
      if (lost || !agreed || stillDirty(deps, undefined, discarded)) {
        unseal(id);
        await thawPeers(peers, id);
        if (!lost) warn(notes.work.length ? `Could not switch vaults while another window is still updating ${notes.work.join(", ")}` : notes.failed.length ? `Could not switch vaults: ${peerFailed(notes)}` : "Could not switch vaults while a window is still saving");
        return false;
      }
      seal(id);
      const quiet = await quietWithin();
      if (lost || !quiet || stillDirty(deps, oldRoot, discarded)) {
        unseal(id);
        await thawPeers(peers, id);
        await inTime(flushLocal(deps).then(() => flushHandoff()));
        warn(pendingMessage(create));
        return false;
      }
      try {
        const info = await deps.open(path, create);
        opened = true;
        // Accepted edits are stored before the read root moves, then the backend epoch flips.
        // The page vault stays on the old folder until reload.
        if (oldRoot && !preserveAccepted(oldRoot)) {
          // The backend already moved. Put the old vault back when we can, and do not reload.
          setBackendRoot(info.path || path);
          return rollback(peers, id, deps, oldRoot, warn, create);
        }
        setBackendRoot(info.path || path);
        // The user could edit until now. No edit from here to the reload; a date still focused is left, and its
        // write, which needs the old vault, puts that back below.
        const shut = shutEdits(deps);
        if (!shut) return rollback(peers, id, deps, oldRoot, warn, create);
        thaw = shut;
      } catch (err) {
        unseal(id);
        await thawPeers(peers, id);
        await flushHandoff();
        warn(create ? "Could not create vault" : "Could not open vault", err);
        return false;
      }
      const peersClean = await waitFor(peers, id, CONFIRM_ACK, CONFIRM, false, noted);
      // Peers have not reloaded yet, so a dirty check here can still roll the root back.
      if (lost || !peersClean || stillDirty(deps, oldRoot, discarded)) return await rollback(peers, id, deps, oldRoot, warn, create, notes);
      // Once RELOAD is sent, peers may already be on the new root. Preserve,
      // then reload. A failed acknowledge keeps this page. Do not open the old root again.
      const reloaded = await reloadPreserved(peers, id, deps, oldRoot, discarded);
      if (!reloaded) {
        warn(pendingMessage(create));
        return false;
      }
      // Shut until the page is gone.
      thaw = () => {};
      return true;
    } catch (err) {
      if (opened && peers) {
        const reloaded = await reloadPreserved(peers, id, deps, oldRoot, discarded);
        if (!reloaded) {
          warn(pendingMessage(create), err);
          return false;
        }
        thaw = () => {};
        return true;
      }
      unseal(id);
      if (peers) await thawPeers(peers, id);
      await flushHandoff();
      warn(create ? "Could not create vault" : "Could not open vault", err);
      return false;
    } finally {
      thaw();
      switching = false;
      if (ourId === id) ourId = "";
    }
  }

  function reset() {
    switching = false;
    lost = false;
    ourId = "";
    sealedFor = null;
    thawPeer();
    cancelled.clear();
  }

  return { install, commit, reset };
}

const prod = createVaultCoordinator({
  seal: sealWrites,
  unseal: unsealWrites,
  sealed: writesSealed,
});

export const installVaultSwitch = prod.install;
export const commitVaultSwitch = prod.commit;

/** Drops coordinator bookkeeping. Tests also call `unsealWrites`. */
export function resetVaultSwitchForTests(): void {
  prod.reset();
}

async function defaultBus(): Promise<EventBus | null> {
  if (!isTauri) return null;
  try {
    const { listen, emit } = await import("@tauri-apps/api/event");
    return {
      listen: (event, handler) => listen(event, (e) => handler(e.payload)).then((stop) => stop),
      emit: (event, payload) => emit(event, payload),
    };
  } catch {
    return null;
  }
}

async function selfLabel(): Promise<string> {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow().label;
}

/** Null means the window list failed: the caller must not switch. */
export async function switchIo(): Promise<SwitchIo | null> {
  if (!isTauri) return { bus: localSaveBus(), others: [], self: "" };
  try {
    const { getAllWindows, getCurrentWindow } = await import("@tauri-apps/api/window");
    const bus = await defaultBus();
    if (!bus) return null;
    const self = getCurrentWindow().label;
    const labels = () => getAllWindows().then((wins) => wins.map((win) => win.label));
    const others = (await labels()).filter((label) => label !== self);
    return { bus, others, self, listWindows: labels };
  } catch {
    return null;
  }
}
