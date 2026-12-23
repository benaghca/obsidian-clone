// Two identities. `backendRoot` is the vault the backend will execute against.
// `pageVault` is the vault this page's models still belong to. A switch
// updates the backend when open() resolves, and leaves the page on the old
// vault until this document reloads. Writers capture the page and submit
// only when it is still the backend.

let root = "";
let page = "";
let clock = 0;
/**
 * Bumped on every backend root change and every seal or unseal. A round trip
 * A to B to A still reads as a change, and so does a peer window's whole switch
 * cycle (sealed on BARRIER, unsealed on THAW) although its own root never moves:
 * the native vault is shared, and may have served B in between.
 */
let generation = 0;
const gens = new Map<string, number>();
const rootWatchers = new Set<() => void>();

export function setBackendRoot(path: string): void {
  if (root === path) return;
  root = path;
  generation += 1;
  for (const hear of rootWatchers) hear();
  ownershipMayHaveChanged();
}

/** Which stretch of ownership this is: a reply is this vault's only if the generation is the same when it lands. */
export function rootGeneration(): number {
  return generation;
}

/** Fired when the backend root actually changes. In-flight list reads must not install after this. */
export function onBackendRootChange(hear: () => void): () => void {
  rootWatchers.add(hear);
  return () => { rootWatchers.delete(hear); };
}

export function backendRoot(): string {
  return root;
}

/** The vault whose notes, canvases, and settings are on this page. */
export function setPageVault(path: string): void {
  page = path;
  ownershipMayHaveChanged();
}

export function pageVault(): string {
  return page;
}

/** Identity a mutation binds at the start of its async work. */
export function sourceVault(): string {
  return page || root;
}

/**
 * Disk callbacks may refresh a model only while this page still owns the
 * backend. A sealed switch, or a backend that has already moved, must not
 * drop an accepted edit and read the other vault.
 */
export function pageOwnsDisk(): boolean {
  if (writesSealedLazy()) return false;
  if (!page) return true;
  return page === root;
}

/** Late import avoids a cycle with the seal module. */
function writesSealedLazy(): boolean {
  // Assigned by saveSeal's module init via registerSeal. Before that, nothing is sealed.
  return sealedNow();
}

let sealedNow = () => false;

let sealedBefore = false;

/**
 * The seal module calls the returned function whenever it seals or unseals.
 * Only a real change of state is a new generation: an unseal that finds the
 * page unsealed (an initiator aborting before it sealed) leaves reads alone.
 */
export function registerSeal(read: () => boolean): () => void {
  sealedNow = read;
  sealedBefore = read();
  return () => {
    const now = sealedNow();
    if (now === sealedBefore) return;
    sealedBefore = now;
    generation += 1;
    ownershipMayHaveChanged();
  };
}

/** A read the page made from its own vault was dropped: a switch held the page, or the backend moved meanwhile. */
export class VaultMoved extends Error {
  constructor() {
    super("vault-moved");
  }
}

/**
 * Run a backend read for this page's vault. It does not start while the page does
 * not own the backend, and its reply is dropped (VaultMoved) if the backend root
 * changed or the page was sealed at all meanwhile, even to another vault and
 * back: the command runs against whatever vault the shared backend has open
 * when it executes.
 */
export async function pageRead<T>(read: () => Promise<T>): Promise<T> {
  if (!pageOwnsDisk()) throw new VaultMoved();
  const from = generation;
  const reply = await read();
  if (generation !== from || !pageOwnsDisk()) throw new VaultMoved();
  return reply;
}

let owned = true;
const regainWatchers = new Set<() => void>();

/**
 * Hear when the page owns the backend again after it did not: a switch rolled
 * back. A finished switch reloads the page instead, and one that stays sealed
 * never calls. Called after the current task, so the switch code runs on first.
 */
export function onPageRegainsDisk(hear: () => void): () => void {
  regainWatchers.add(hear);
  return () => { regainWatchers.delete(hear); };
}

function ownershipMayHaveChanged(): void {
  const now = pageOwnsDisk();
  const regained = now && !owned;
  owned = now;
  if (regained) setTimeout(() => {
    if (!pageOwnsDisk()) return;
    for (const hear of [...regainWatchers]) hear();
  }, 0);
}

/**
 * A foreign modify may replace a view only when it is this file, it is not
 * our own echo, and the page still owns the backend.
 */
export function deliverForeignChange(matches: boolean, echoing: boolean, drop: () => void, load: () => void): void {
  if (!matches || echoing || !pageOwnsDisk()) return;
  drop();
  load();
}

/** Next generation for `path`. A later edit compares greater than an earlier one. */
export function bumpPathGen(path: string): number {
  const next = ++clock;
  gens.set(path, next);
  return next;
}

/**
 * Next generation for `path`, above `floor` too: a record loaded from another page's clock can
 * carry a higher one, and its successor must compare greater (S1208 RY review r28).
 */
export function bumpPathGenAbove(path: string, floor: number): number {
  clock = Math.max(clock, floor);
  return bumpPathGen(path);
}

export function pathGen(path: string): number {
  return gens.get(path) ?? 0;
}

/**
 * Per board or drawing path, the edit generations this page's landed saves are known to hold
 * (S1208 SK review r7): each span runs from the first edit of the text a save carried to the
 * last. A path's generation counts write attempts as well, so it is no evidence of that.
 */
const landed = new Map<string, { from: number; to: number }[]>();

export function markLanded(path: string, from: number, to: number): void {
  const spans = (landed.get(path) ?? []).filter((span) => span.from !== from);
  spans.push({ from, to });
  landed.set(path, spans.slice(-8));
}

/** True when a save of this page that landed holds the edit of generation `gen` at `path`. */
export function landedHolds(path: string, gen: number): boolean {
  return (landed.get(path) ?? []).some((span) => span.from <= gen && gen <= span.to);
}

export function resetBackendRootForTests(): void {
  root = "";
  page = "";
  clock = 0;
  owned = true;
  sealedBefore = sealedNow();
  gens.clear();
  landed.clear();
}
