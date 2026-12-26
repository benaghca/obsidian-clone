// Direct writers (link updates, properties, attachments, an unloaded note,
// a create or a copy) have no dirty set of their own. While this page does
// not own the backend they queue here, tagged with the vault captured when
// the operation was accepted. Each page stores only its own record. A reload
// reads every page's record. The switch keeps the page when that write does
// not acknowledge.

import { Text } from "@codemirror/state";
import { api, type DiskVersion, type FileEntry } from "./api";
import { applyFileMoves, filePathMoves } from "./canvas/document";
import { conflictCopyStem, merge3 } from "./editor/merge3";
import { normalizeLineBreaks } from "./editor/minimalChange";
import { retryDelay } from "./fileSave";
import {
  ackRecord,
  dropKey,
  forgetStorageForTests,
  HANDOFF_PREFIX,
  itemKey,
  itemKind,
  pageStoreOf,
  storage,
  storedKeys,
  stripLegacy,
  writeItem,
  type ItemKind,
  type StoredHandoff,
} from "./handoffStore";
import { drainAllows, pathHeld } from "./holdDrain";
import { type Changes, combineChanges, decodeChanges, encodeChanges, isEmpty, noChanges, type SharedFile } from "./settings/obsidian";
import { commitObsidian, type Committed } from "./settings/obsidianWrite";
import { writesSealed } from "./saveSeal";
import { backendRoot, bumpPathGen, bumpPathGenAbove, landedHolds, pathGen, sourceVault } from "./vaultRoot";

const pageId = `${Date.now().toString(36)}-${Math.random().toString(16).slice(2)}`;
const STORE = HANDOFF_PREFIX + pageId;

interface NoteHandoff {
  vault: string;
  path: string;
  text: string;
  gen: number;
  key: string;
  /** Set only for a restore save. Replay keeps the write conditional. */
  expected?: DiskVersion;
  approved?: string[];
  /**
   * An editor save's or link update's base: the text it last read or wrote. Replay writes only
   * over that text, and merges another writer's newer version in (S1208 RA review r2).
   */
  base?: string;
  /**
   * The exact stored text of a record this one replaced under the same key (a cell's change in a
   * queued record's place) that storage may still hold: this one's landing must retire it too
   * (S1208 RY review r29).
   */
  prior?: string[];
  /** Heard once it landed, with the text written (a replay's merged text, say) and the path it landed at. */
  notify?: (text: string, path: string) => void;
}

interface ConfigHandoff {
  vault: string;
  /** A .grove file's name. `obsidian/` names never come here: they have a lane (below). */
  name: string;
  text: string;
  key: string;
}

/**
 * Edits to Obsidian's settings files. Each accepted edit is one record in the webview's
 * storage, which every window of Grove shares, and a record is never changed once written:
 * a later edit is a new record. Every write of a file reads all of that file's records at
 * that moment (any window's), applies them oldest first onto the file as it is then, and on
 * success removes exactly the records it applied, each only while its key still holds the
 * text that was read. An edit accepted meanwhile, in this window or another, is a record the
 * write never saw and stays for the next one. So no window can write an older edit after a
 * newer one has reached the file: the newer one's write took every older record with it.
 */
interface ObsRecord {
  key: string;
  /** The stored text, as read: acknowledged only while the key still holds exactly this. */
  raw: string;
  vault: string;
  file: SharedFile;
  /** When it was accepted, the page that accepted it and that page's count: the order. */
  at: number;
  page: string;
  ord: number;
  edits: Changes;
}

/** Told every outcome of a write of an .obsidian file: replays and retries too, not only the store's own. */
let reportObsidian: (vault: string, file: SharedFile, result: Committed) => void = () => {};

export function setObsidianReport(fn: (vault: string, file: SharedFile, result: Committed) => void): void {
  reportObsidian = fn;
}

/** This page's writes of one file, one at a time, and its edits storage refused (kept here). */
interface ObsLane {
  vault: string;
  file: SharedFile;
  unstored: ObsRecord[];
  /** Edits a write put on disk whose records haven't all been confirmed gone, oldest first (S1208 RY review r35). */
  applied: ObsRecord[];
  chain: Promise<unknown>;
}

const OBSIDIAN = "obsidian/";
const isObsidian = (name: string) => name.startsWith(OBSIDIAN);
const lanes = new Map<string, ObsLane>();
let obsOrd = 0;
let obsLastAt = 0;

interface StructHandoff {
  vault: string;
  kind: "note" | "folder";
  path: string;
  content: string;
  key: string;
  /** This page's number for the create: two accepted creates of one path are two records (review r16). */
  seq?: number;
  resolve?: (entry: FileEntry) => void;
}

interface BytesHandoff {
  vault: string;
  path: string;
  op: "write" | "replace";
  b64: string;
  key: string;
  /** A new file's write: this page's number for it, so two are two records (review r18). */
  seq?: number;
  /** Records it superseded under its own key, by exact text: its landing retires them (r19). */
  prior?: string[];
  resolve?: () => void;
}

interface PropHandoff {
  vault: string;
  path: string;
  edit: unknown;
  /** Submission order. Distinct edits of one file each keep their own number. */
  ord: number;
  key: string;
  /** Owned by the in-flight replay. Stays queued so a switch still counts it. */
  replaying?: boolean;
  resolve?: (result: unknown) => void;
}

interface CopyHandoff {
  vault: string;
  from: string;
  path: string;
  key: string;
  resolve?: (entry: FileEntry) => void;
}

interface LaterJob {
  vault: string;
  run: () => Promise<void>;
}

interface DirtySnap {
  path: string;
  text: string;
  gen: number;
  expected?: DiskVersion;
  approved?: string[];
  base?: string;
}

interface ConfigSnap {
  name: string;
  text: string;
}

interface RawHandoff {
  seq?: number;
  vault?: string;
  path?: string;
  from?: string;
  name?: string;
  text?: string;
  gen?: number;
  kind?: string;
  content?: string;
  op?: string;
  b64?: string;
  edit?: unknown;
  ord?: number;
  notes?: { vault: string; path: string; text: string; gen?: number; expected?: DiskVersion; approved?: string[]; base?: string }[];
  expected?: DiskVersion;
  approved?: string[];
  base?: string;
  configs?: { vault: string; name: string; text: string }[];
  structural?: { vault: string; kind: string; path: string; content?: string }[];
  bytes?: { vault: string; path: string; op: string; b64: string }[];
  props?: { vault: string; path: string; edit: unknown }[];
}

let quiet: Promise<void> = Promise.resolve();
const notes = new Map<string, NoteHandoff>();
const configs = new Map<string, ConfigHandoff>();
const structural: StructHandoff[] = [];
const bytesJobs: BytesHandoff[] = [];
const propJobs: PropHandoff[] = [];
let propSeq = 0;
/** Serial property replay still in flight. Quiet and a later flush both wait for it. */
let propReplay: Promise<void> | null = null;
const copies: CopyHandoff[] = [];
const later: LaterJob[] = [];
const sendingConfig = new Map<string, string>();
/**
 * Replays a flush took out of the queues and has not seen settle, by durable key ("" for a
 * deferred job, which has none), with how many are in flight under it (S1208 RA review r14,
 * r15). Nothing in the queues names them, so persistOwn keeps these keys live until the write
 * is acknowledged (which drops the key) or put back in its queue.
 */
const flying = new Map<string, number>();
/**
 * The exact record text each queued job stored under its key, or was loaded from (S1208 RA review
 * r16). Its acknowledgement drops the key only while the key still holds that text.
 */
const owned = new WeakMap<object, string>();
/**
 * Record texts a job wrote under a key whose read-back failed (S1208 RY review r33): storage may
 * hold them, or not. Each stays the job's own until a confirmed write of the job replaces it, so a
 * check of what the job owns (ownedNow) and its retirement (ourTexts) count it too.
 */
const tried = new WeakMap<object, { key: string; raw: string }[]>();
const triedAt = (job: object, key: string) => (tried.get(job) ?? []).filter((entry) => entry.key === key).map((entry) => entry.raw);
/**
 * Jobs moved whose stored record may still name the path they had (S1208 RY review r32, r33): a
 * write of the moved record was refused, unconfirmed, or not tried because storage couldn't be read.
 * A job leaves once a write of its record is confirmed. Each durable commit tries again and fails
 * while one is left, so a restart meanwhile isn't counted safe.
 */
const stalePath = new WeakSet<object>();
/** How each moved job whose key isn't this page's is tried again (its own key is rewritten by every commit). */
const restage = new Map<object, () => void>();

function forgetTried(job: object, key: string): void {
  tried.set(job, (tried.get(job) ?? []).filter((entry) => entry.key !== key));
}

/** What `job` owns at `key` now: its confirmed text, or an unconfirmed one storage turns out to hold. */
function ownedNow(job: object, key: string): string | undefined {
  const texts = triedAt(job, key);
  if (texts.length) {
    const disk = storage();
    let held: string | null = null;
    try { held = disk ? disk.getItem(key) : null; } catch { held = null; }
    if (held !== null && texts.includes(held)) {
      owned.set(job, held);
      forgetTried(job, key);
    }
  }
  return owned.get(job);
}

/** Every other text of `job`'s that `key` may hold: ones it replaced there (`prior`), and its unconfirmed writes. */
function ourTexts(job: { key: string; prior?: string[] }, key: string): string[] | undefined {
  const texts = [...(job.prior ?? []), ...triedAt(job, key)];
  return texts.length ? texts : undefined;
}
let createSeq = 0;
/** Bytes writes out (replayed or direct), by vault and path: the file's next write waits (r18). */
const bytesOut = new Map<string, number>();
const bytesId = (vault: string, path: string) => `${vault}\0${path}`;
/** New files' writes that landed, by vault and path, until a file list shows them (review r19). */
const landedNew = new Set<string>();

/**
 * A record that the record under some key replaced by a move, and that may still be in storage
 * (S1208 RA review r17, r18): an item key with the exact text moved, or a legacy blob's note.
 */
interface Move {
  key: string;
  raw?: string;
  note?: { vault: string; path: string; gen: number };
  /** A legacy blob's bytes row a newer replacement superseded (review r20). */
  bytes?: { vault: string; path: string; op: string; b64: string };
}

/**
 * Moves not known to be finished, by the key whose record replaced them (review r18). They belong
 * to the key, not to a job, so whatever is written there next (a later commit, a newer payload,
 * a tombstone once the payload landed) still names them, and a later move carries them on. A
 * marker goes only when its source no longer holds what was moved.
 */
const keyMoves = new Map<string, Move[]>();

/** The rows of a legacy blob `move` names, as a filter. */
function legacyHit(move: Move): { notes?: (note: { vault?: string; path?: string; gen?: number }) => boolean; bytes?: (row: { vault?: string; path?: string; op?: string; b64?: string }) => boolean } {
  if (move.note) {
    const { vault, path, gen } = move.note;
    return { notes: (note) => note.vault === vault && note.path === path && (note.gen ?? 0) <= gen };
  }
  if (move.bytes) {
    const { vault, path, op, b64 } = move.bytes;
    return { bytes: (row) => row.vault === vault && row.path === path && row.op === op && row.b64 === b64 };
  }
  return {};
}

/** True while `move`'s source still holds what was moved. */
function sourceThere(move: Move, disk: Storage): boolean {
  const raw = disk.getItem(move.key);
  if (raw === null) return false;
  if (move.raw !== undefined) return raw === move.raw;
  const hit = legacyHit(move);
  try {
    const body = JSON.parse(raw) as StoredHandoff;
    return (!!hit.notes && (body.notes ?? []).some(hit.notes)) || (!!hit.bytes && (body.bytes ?? []).some(hit.bytes));
  } catch {
    return false;
  }
}

/**
 * True when `move`'s source no longer holds what was moved, after trying to remove it once. A
 * source record that itself names moves still unfinished stays until they are (review r20): it is
 * the record that keeps their sources from replaying.
 */
function moveDone(move: Move, disk: Storage): boolean {
  try {
    if (!sourceThere(move, disk)) return true;
    if (move.raw !== undefined) {
      let nested: Move[] = [];
      try { nested = movesOf((JSON.parse(move.raw) as { movedFrom?: unknown }).movedFrom).filter((inner) => inner.key !== move.key); } catch { nested = []; }
      if (nested.some((inner) => sourceThere(inner, disk))) return false;
      disk.removeItem(move.key);
      return !sourceThere(move, disk);
    }
    const hit = legacyHit(move);
    stripLegacy(move.key, (body) => ({
      ...body,
      ...(hit.notes ? { notes: (body.notes ?? []).filter((note) => !hit.notes!(note)) } : {}),
      ...(hit.bytes ? { bytes: (body.bytes ?? []).filter((row) => !hit.bytes!(row)) } : {}),
    }));
    return !sourceThere(move, disk);
  } catch {
    return false;
  }
}

/** True when the record stored at `key` names every one of `moves` (review r20). */
function namesAll(key: string, moves: Move[]): boolean {
  let stored: Move[] = [];
  try { stored = movesOf((JSON.parse(storage()?.getItem(key) ?? "null") as { movedFrom?: unknown } | null)?.movedFrom); } catch { return false; }
  const ids = new Set(stored.map((move) => JSON.stringify(move)));
  return moves.every((move) => ids.has(JSON.stringify(move)));
}

/** True when a record still to be written names `key` as one it replaces (review r19). */
function waitingSource(key: string): boolean {
  for (const list of keyMoves.values()) if (list.some((move) => move.key === key)) return true;
  return false;
}

/** Try to finish `key`'s moves. Returns the ones whose source is still there. */
function settleKey(key: string): Move[] {
  const list = keyMoves.get(key);
  if (!list?.length) return [];
  const disk = storage();
  if (!disk) return list;
  const left = list.filter((move) => !moveDone(move, disk));
  if (left.length) keyMoves.set(key, left);
  else keyMoves.delete(key);
  return left;
}

/**
 * Write `job`'s record: `value`, naming `key`'s unfinished moves, read back. Then, with that record
 * in place, try to finish those moves. Remembers the exact text as the job's own; a refused write
 * leaves what the job owned before, which is what storage still holds (review r17).
 */
function ownItem(job: object, key: string, value: object): boolean {
  const list = keyMoves.get(key);
  const body = list?.length ? { ...value, movedFrom: list } : value;
  const json = JSON.stringify(body);
  if (!writeItem(key, body)) {
    // Refused, or written and not read back: storage may hold it. Still the job's (review r33).
    const list = (tried.get(job) ?? []).filter((entry) => !(entry.key === key && entry.raw === json));
    tried.set(job, [...list, { key, raw: json }]);
    return false;
  }
  owned.set(job, json);
  forgetTried(job, key);
  stalePath.delete(job);
  // The very text an earlier attempt here is owed for (oweAttempt) is this job's record now: it stays.
  for (const entry of [...owed]) if (entry.key === key && entry.raw === undefined && entry.prior?.includes(json)) {
    entry.prior = entry.prior.filter((text) => text !== json);
    if (!entry.prior.length && !entry.row && !entry.job) owed.splice(owed.indexOf(entry), 1);
  }
  settleKey(key);
  return true;
}

/**
 * After a move's new record at `key` wasn't confirmed: is it there after all (S1208 RY review r34)?
 * "there": read again, it is, and it is the job's record now. "no": the key holds something else, so
 * nothing was written. "unread": still not known. The job then keeps its old record, and whatever of
 * the attempt is at `key` is owed: retired as soon as the key can be read, by its exact text only, so
 * it can't replay once the job has landed from its old key. A commit fails while it is owed.
 */
function settleAttempt(job: { vault: string }, key: string): "there" | "no" | "unread" {
  const texts = triedAt(job, key);
  const disk = storage();
  let held: string | null | undefined;
  try { held = disk ? disk.getItem(key) : undefined; } catch { held = undefined; }
  if (held === undefined) return "unread";
  if (held === null || held !== texts[texts.length - 1]) {
    // An older attempt's text there is still the job's, and is written over by the next.
    if (held === null || !texts.includes(held)) forgetTried(job, key);
    return "no";
  }
  owned.set(job, held);
  forgetTried(job, key);
  stalePath.delete(job);
  settleKey(key);
  return "there";
}

function oweAttempt(job: { vault: string }, key: string): void {
  const prior = triedAt(job, key);
  // One entry for the key, however often the move is tried.
  for (const entry of [...owed]) if (entry.key === key && entry.raw === undefined && !entry.row && !entry.job && entry.prior?.every((text) => prior.includes(text))) owed.splice(owed.indexOf(entry), 1);
  settleOrOwe({ key, raw: undefined, prior, vault: job.vault });
}

/**
 * A key whose payload is done with (landed, superseded or discarded). It goes, unless a record it
 * replaced is still in storage: then a tombstone naming that record stays in its place until it
 * is gone, so no later load replays it (review r18). Only while the key still holds `raw`, the
 * text the job owned; another payload there is that payload's record. Without `raw`: nothing of
 * the job's to drop.
 */
function retireKey(key: string, raw: string | undefined, edit: (body: StoredHandoff) => StoredHandoff = (body) => body): boolean {
  if (!itemKind(key)) return stripLegacy(key, edit);
  const left = settleKey(key);
  if (!left.length) return ackRecord(key, raw, edit);
  const disk = storage();
  // Storage that can't be had isn't a key that holds nothing (S1208 RY review r33).
  if (!disk) return false;
  if (raw === undefined) return true;
  try { if (disk.getItem(key) !== raw) return true; } catch { return false; }
  return writeItem(key, { movedFrom: left });
}

/** A stored record holding a payload, not a tombstone or free space. */
function holdsPayload(raw: string | null): boolean {
  if (raw === null) return false;
  try {
    const body = JSON.parse(raw) as { vault?: unknown };
    return typeof body.vault === "string";
  } catch {
    return true;
  }
}

/**
 * Move `job`'s stored record from `oldKey` to the key for (`store`, `kind`, `id`) (S1208 RA review
 * r17, r18). The old record is retired only while it holds exactly what this job owns, so a
 * record another page changed since is not taken. A destination key that holds another payload
 * is that payload's: the next free key is used instead (`id` with a numbered suffix). The new
 * record is written first, naming the old key and the moves it carried, and read back; only then
 * is the old key removed. A refused new write keeps the old key as the job's: its record is
 * rewritten in place with the new path where storage allows, and stays as it was otherwise (the
 * next commit tries again). Returns the key the job owns now.
 */
function moveRecord(job: { vault: string }, oldKey: string, store: string, kind: ItemKind, id: string, value: object): string {
  let newKey = itemKey(store, kind, id);
  const disk = storage();
  // A key that can't be read isn't one holding nothing (S1208 RY review r33): no move is made, and
  // the job stays where it is, its record still to be confirmed (stalePath), tried by each commit.
  if (!disk) return oldKey;
  const mine = ownedNow(job, oldKey);
  let held: string | null = null;
  try { held = disk.getItem(oldKey); } catch { return oldKey; }
  // The old key is rewritten only while it still holds what this job owns (review r19): a record
  // another window changed since is that window's, and stays as it is.
  const rewrite = () => { if (mine === undefined || held === mine) ownItem(job, oldKey, value); };
  if (newKey === oldKey) {
    rewrite();
    return oldKey;
  }
  const carried = keyMoves.get(oldKey) ?? [];
  const retire: Move[] = mine !== undefined && held === mine ? [{ key: oldKey, raw: mine }] : [];
  const ours = (key: string, raw: string | null) => [...carried, ...retire].some((move) => move.key === key && move.raw === raw);
  for (let n = 1; ; n++) {
    let there: string | null = null;
    try { there = disk.getItem(newKey); } catch { return oldKey; }
    // An earlier attempt of this job's own there, not confirmed then, is written over (review r34).
    if (!holdsPayload(there) || ours(newKey, there) || triedAt(job, newKey).includes(there!)) break;
    // The same move already made by another window that loaded this record: it is this job's.
    let marks: Move[] = [];
    try { marks = movesOf((JSON.parse(there!) as { movedFrom?: unknown }).movedFrom); } catch { marks = []; }
    if (mine !== undefined && marks.some((move) => move.key === oldKey && move.raw === mine)) {
      owned.set(job, there!);
      stalePath.delete(job);
      keyMoves.set(newKey, marks);
      keyMoves.delete(oldKey);
      return newKey;
    }
    newKey = itemKey(store, kind, `${id}\0~${n}`);
  }
  const before = keyMoves.get(newKey);
  keyMoves.set(newKey, [...(before ?? []), ...carried, ...retire]);
  if (!ownItem(job, newKey, value)) {
    const attempt = settleAttempt(job, newKey);
    if (attempt !== "there") {
      if (before) keyMoves.set(newKey, before);
      else keyMoves.delete(newKey);
      rewrite();
      if (attempt === "unread") oweAttempt(job, newKey);
      return oldKey;
    }
  }
  keyMoves.delete(oldKey);
  return newKey;
}

/** Normalize a stored `movedFrom` (one marker in review r17's records, a list since r18). */
function movesOf(value: unknown): Move[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const out: Move[] = [];
  for (const item of list as { key?: unknown; raw?: unknown; note?: { vault?: unknown; path?: unknown; gen?: unknown }; bytes?: { vault?: unknown; path?: unknown; op?: unknown; b64?: unknown } }[]) {
    if (!item || typeof item.key !== "string") continue;
    if (typeof item.raw === "string") out.push({ key: item.key, raw: item.raw });
    else if (item.note && typeof item.note.vault === "string" && typeof item.note.path === "string") {
      out.push({ key: item.key, note: { vault: item.note.vault, path: item.note.path, gen: typeof item.note.gen === "number" ? item.note.gen : 0 } });
    } else if (item.bytes && typeof item.bytes.vault === "string" && typeof item.bytes.path === "string" && typeof item.bytes.op === "string" && typeof item.bytes.b64 === "string") {
      out.push({ key: item.key, bytes: { vault: item.bytes.vault, path: item.bytes.path, op: item.bytes.op, b64: item.bytes.b64 } });
    }
  }
  return out;
}

/**
 * Before anything is loaded: every record's unfinished moves are tried again (review r17). A
 * source is suppressed for this load whether it could be removed or not (review r18), and an
 * unfinished one's marker stays with the key. A tombstone whose moves are all finished goes.
 * The markers, and what they name, are read from `records`, the snapshot the load uses too, so no
 * later read can hide one (S1208 RY review r34).
 */
function settleMoves(records: Map<string, string>): { keys: Set<string>; legacy: Move[] } {
  const keys = new Set<string>();
  const legacyRows: Move[] = [];
  for (const [key, raw] of records) {
    let saved: { movedFrom?: unknown; vault?: unknown } | null = null;
    try { saved = JSON.parse(raw); } catch { saved = null; }
    if (!saved || typeof saved !== "object" || saved.movedFrom === undefined) continue;
    const list = movesOf(saved.movedFrom).filter((move) => move.key !== key);
    if (!list.length) continue;
    keyMoves.set(key, list);
    const left = settleKey(key);
    for (const move of list) {
      if (move.raw === undefined) legacyRows.push(move);
      else if (records.get(move.key) === move.raw) keys.add(move.key);
    }
    if (!left.length && typeof saved.vault !== "string") dropKey(key);
  }
  return { keys, legacy: legacyRows };
}

const knownKeys = new Set<string>([STORE]);
let captureDirty: () => DirtySnap[] = () => [];
let captureConfig: () => ConfigSnap[] = () => [];
let retryTimer = 0;
let retryAttempt = 0;

const noteKey = (vault: string, path: string) => `${vault}\0${path}`;
const configKey = (vault: string, name: string) => `${vault}\0${name}`;

export function setDirtyCapture(fn: () => DirtySnap[]): void {
  captureDirty = fn;
}

export function setConfigCapture(fn: () => ConfigSnap[]): void {
  captureConfig = fn;
}

export function handoffPending(vault = backendRoot()): boolean {
  for (const note of notes.values()) if (note.vault === vault) return true;
  for (const config of configs.values()) if (config.vault === vault) return true;
  // .obsidian edits in the durable record wait for their vault without holding anything up.
  if (!obsidianDurable(vault)) return true;
  if (structural.some((job) => job.vault === vault)) return true;
  if (bytesJobs.some((job) => job.vault === vault)) return true;
  if (propJobs.some((job) => job.vault === vault)) return true;
  if (copies.some((job) => job.vault === vault)) return true;
  if (later.some((job) => job.vault === vault)) return true;
  if (owed.some((entry) => entry.vault === vault)) return true;
  return false;
}

/** A flush's replay is still waiting for the backend: the queues do not account for it. */
export function handoffInFlight(): boolean {
  return flying.size > 0;
}

export function queuedNote(vault: string, path: string): string | undefined {
  return notes.get(noteKey(vault, path))?.text;
}

export function queuedConfig(vault: string, name: string): string | undefined {
  return configs.get(configKey(vault, name))?.text;
}

export function queuedBytes(vault: string, path: string): string | undefined {
  return bytesJobs.find((job) => job.vault === vault && job.path === path)?.b64;
}

export function queuedStructural(): { vault: string; kind: string; path: string; content: string }[] {
  return structural.map(({ vault, kind, path, content }) => ({ vault, kind, path, content }));
}

export function queuedProp(vault: string, path: string): unknown {
  return propJobs.find((job) => job.vault === vault && job.path === path)?.edit;
}

export function queuedCopy(vault: string, from: string): string | undefined {
  return copies.find((job) => job.vault === vault && job.from === from)?.path;
}

/** Queued text, or a recovery write that has left the queue but not finished. */
export function authoritativeNote(vault: string, path: string): string | undefined {
  // A replay out is found at its path now: one moved away isn't the text of a new note at the old name (review r30).
  return replaysAt(vault, path).find((flight) => flight.sending !== undefined)?.sending ?? notes.get(noteKey(vault, path))?.text;
}

/** Boards and drawings: JSON, never merged by lines. */
const UNMERGED = /\.(canvas|excalidraw)$/i;

/**
 * A later write of this page passed the queued record, so its replay retires it unsent. A path
 * generation is this page's count: it can retire only this page's record (S1208 SK review r6).
 * Another page's record is checked against the disk by its write. A board's or a drawing's record
 * is retired only by a landed save known to hold its edit (review r7).
 */
function passed(saved: NoteHandoff): boolean {
  if (!saved.key.startsWith(STORE + ".")) return false;
  return UNMERGED.test(saved.path) ? landedHolds(saved.path, saved.gen) : pathGen(saved.path) > saved.gen;
}

/** The note's queued record, if the replay would still send it (a later write for the path passes it). */
function liveNote(vault: string, path: string): NoteHandoff | undefined {
  const job = notes.get(noteKey(vault, path));
  return job && !passed(job) ? job : undefined;
}

/**
 * What a writer editing a note that isn't open starts from: the note's queued record, with the
 * guards its write carries (`base`, or a restore's `expected`), if the replay would still send it
 * (S1208 RY review r26). Not a replay still out: wait for `noteReplaying` first.
 */
export interface PendingNote { text: string; base?: string; expected?: DiskVersion; approved?: string[]; /** The record, for writeNoteFrom. */ from?: unknown }
export function pendingNote(vault: string, path: string): PendingNote | undefined {
  const job = liveNote(vault, path);
  if (!job) return undefined;
  return { text: job.text, from: job, ...(job.expected ? { expected: job.expected, ...(job.approved ? { approved: job.approved } : {}) } : job.base !== undefined ? { base: job.base } : {}) };
}

/**
 * Every replay still out that writes the note at `path` now: one moved there while it waited
 * included (S1208 RY review r30). Settles once each has landed or gone back to the queue.
 */
export function noteReplaying(vault: string, path: string): Promise<void> | undefined {
  const out = replaysAt(vault, path);
  return out.length ? Promise.all(out.map((flight) => flight.done)).then(() => {}) : undefined;
}

/** A .grove file's newest text still being handed off. Not for `obsidian/` names: see pendingObsidianEdits. */
export function authoritativeConfig(vault: string, name: string): string | undefined {
  if (isObsidian(name)) return undefined;
  return sendingConfig.get(configKey(vault, name)) ?? configs.get(configKey(vault, name))?.text;
}

const laneId = (vault: string, file: SharedFile) => configKey(vault, OBSIDIAN + file);

/**
 * Records apply by the time each was accepted. Two windows' edits accepted in the same
 * millisecond tie, and are then put in the order of their page ids, which need not be the order
 * they were accepted in; within one page the count keeps its order. Only two edits to the same
 * key, made in two windows within one millisecond, can come out the other way round.
 */
const byAge = (x: ObsRecord, y: ObsRecord) => x.at - y.at || (x.page < y.page ? -1 : x.page > y.page ? 1 : x.ord - y.ord);
const fold = (records: readonly ObsRecord[]): Changes => records.reduce((all, record) => combineChanges(all, record.edits), noChanges());

function parseObsRecord(key: string, raw: string): ObsRecord | null {
  let saved: { vault?: unknown; name?: unknown; text?: unknown; at?: unknown; ord?: unknown; page?: unknown };
  try { saved = JSON.parse(raw) as typeof saved; } catch { return null; }
  if (!saved || typeof saved.vault !== "string" || typeof saved.name !== "string" || typeof saved.text !== "string" || !isObsidian(saved.name)) return null;
  const edits = decodeChanges(saved.text);
  if (!edits) return null;
  return {
    key,
    raw,
    vault: saved.vault,
    file: saved.name.slice(OBSIDIAN.length) as SharedFile,
    at: typeof saved.at === "number" ? saved.at : 0,
    page: typeof saved.page === "string" ? saved.page : pageStoreOf(key),
    ord: typeof saved.ord === "number" ? saved.ord : 0,
    edits,
  };
}

/**
 * Every edit to `vault`'s .obsidian files (or one of them) not yet acknowledged, read now, oldest
 * first. `read.all` goes false when the list stopped part way or a record couldn't be read.
 */
function obsidianRecords(vault: string, file?: SharedFile, read?: { all: boolean }): ObsRecord[] {
  const out: ObsRecord[] = [];
  const got = { lost: false };
  const disk = storage(got);
  // This page's own copy of a record stands for the stored one; one a write applied is only waiting to go.
  const mine = new Set<string>();
  for (const lane of lanes.values()) for (const record of [...lane.unstored, ...lane.applied]) mine.add(record.key);
  // Storage lost since may hold older edits: written later, they would undo these (review r35).
  if (got.lost && read) read.all = false;
  if (disk) {
    for (const key of storedKeys(disk, read)) {
      if (itemKind(key) !== "c" || mine.has(key)) continue;
      let raw: string | null = null;
      try { raw = disk.getItem(key); } catch { if (read) read.all = false; }
      const record = raw === null ? null : parseObsRecord(key, raw);
      if (record && record.vault === vault && (!file || record.file === file)) out.push(record);
    }
  }
  for (const lane of lanes.values()) if (lane.vault === vault && (!file || lane.file === file)) out.push(...lane.unstored);
  return out.sort(byAge);
}

/** Every edit to one .obsidian file not yet on disk (any window's, oldest first), or null. */
export function pendingObsidianEdits(vault: string, file: SharedFile): Changes | null {
  const records = obsidianRecords(vault, file);
  return records.length ? fold(records) : null;
}

/** True when every pending edit this page made to `vault`'s .obsidian files is in the durable record. */
export function obsidianDurable(vault: string, file?: SharedFile): boolean {
  for (const lane of lanes.values()) {
    if (lane.vault !== vault || (file && lane.file !== file)) continue;
    // One applied but held only here, an older one still stored: a restart would replay the older alone (review r35).
    if (lane.unstored.length || lane.applied.some((record) => !record.raw)) return false;
  }
  return true;
}

/** True when `vault` has .obsidian edits (any window's) not yet on disk, or applied ones whose records haven't gone. */
export function obsidianPending(vault: string, file?: SharedFile): boolean {
  return lanesApplied(vault, file).length > 0 || obsidianRecords(vault, file).length > 0;
}

function laneOf(vault: string, file: SharedFile): ObsLane {
  const id = laneId(vault, file);
  let lane = lanes.get(id);
  if (!lane) lanes.set(id, (lane = { vault, file, unstored: [], applied: [], chain: Promise.resolve() }));
  return lane;
}

const recordValue = (record: ObsRecord) => ({ vault: record.vault, name: OBSIDIAN + record.file, text: encodeChanges(record.edits), at: record.at, page: record.page, ord: record.ord });

function storeRecord(record: ObsRecord): boolean {
  knownKeys.add(record.key);
  const value = recordValue(record);
  if (!writeItem(record.key, value)) return false;
  record.raw = JSON.stringify(value);
  return true;
}

/**
 * Accept edits to one .obsidian file: a new record, after every edit accepted before it, in
 * the durable record at once, so a close, a crash or a vault switch keeps it. False when
 * storage refused it (it is then kept in this page and stored again when possible).
 */
export function stageObsidianEdits(vault: string, file: SharedFile, edits: Changes): boolean {
  if (isEmpty(edits)) return true;
  if (inMemory) {
    inMemory.tell();
    return true;
  }
  obsLastAt = Math.max(Date.now(), obsLastAt);
  const ord = ++obsOrd;
  const record: ObsRecord = { key: ownKey("c", `${laneId(vault, file)}\0${ord}`), raw: "", vault, file, at: obsLastAt, page: STORE, ord, edits };
  if (storeRecord(record)) return true;
  laneOf(vault, file).unstored.push(record);
  return false;
}

/** The records a write applied are the lane's to retire now; none of them is written again. */
function acknowledge(lane: ObsLane, applied: readonly ObsRecord[]): void {
  lane.unstored = lane.unstored.filter((record) => !applied.includes(record));
  lane.applied.push(...applied);
  retireApplied(lane);
}

/**
 * Remove the lane's applied records, oldest first, each only while its key still holds it. It stops
 * at the first one not confirmed gone (storage refused, a read that throws, a refused removal): the
 * newer ones stay, so a restart replays them all, in order, and never an older edit alone over a
 * newer one already on disk (S1208 RY review r35, r36). Each flush and commit goes on from there.
 */
function retireApplied(lane: ObsLane): void {
  while (lane.applied.length) {
    const [record] = lane.applied;
    const got = { lost: false };
    const disk = storage(got);
    if (got.lost) return;
    if (disk) {
      let held: string | null;
      try { held = disk.getItem(record.key); } catch { return; }
      // One held only here may have been written and not read back: it goes too.
      if (held !== null && held === (record.raw || JSON.stringify(recordValue(record))) && !dropKey(record.key)) return;
    }
    lane.applied.shift();
  }
}

/** The lanes of `vault` with applied records still to go. */
function lanesApplied(vault: string, file?: SharedFile): ObsLane[] {
  return [...lanes.values()].filter((lane) => lane.vault === vault && (!file || lane.file === file) && lane.applied.length > 0);
}

/**
 * Write every pending edit to one .obsidian file (all windows', oldest first), merged onto the
 * file as it is now (settings/obsidianWrite.ts), after any write of that file this page already
 * has running. The records are read again on every attempt. "queued" when this page can't write
 * to `vault` now. On success the records applied are removed; on a refusal nothing is.
 */
export function commitObsidianLane(vault: string, file: SharedFile): Promise<"queued" | Committed> {
  if (inMemory) return Promise.resolve({ ok: true, wrote: false });
  const lane = laneOf(vault, file);
  const run = async (): Promise<"queued" | Committed> => {
    if (!canSubmit(vault)) return "queued";
    retireApplied(lane);
    // An edit that can't be read isn't skipped: written after a newer one that was, it would undo
    // it. Nothing is written, and the edits wait for the next try (S1208 RY review r34).
    const read = { all: true };
    const unread: Committed = { ok: false, reason: "read", error: "the edits waiting in the page's storage could not be read" };
    let applied: ObsRecord[] = obsidianRecords(vault, file, read);
    if (read.all && !applied.length) return { ok: true, wrote: false };
    const result = !read.all ? unread : await track(commitObsidian(file, () => {
      applied = obsidianRecords(vault, file, read);
      if (!read.all) throw unread;
      return fold(applied);
    })).catch((err: unknown) => {
      if (err === unread) return unread;
      throw err;
    });
    if (result.ok) acknowledge(lane, applied);
    try { reportObsidian(vault, file, result); } catch { /* reporting never stops a write */ }
    return result;
  };
  const job = lane.chain.then(run, run);
  lane.chain = job.then(() => {}, () => {});
  return job;
}

/** The .obsidian files of `vault` with edits waiting, any window's. */
function obsidianFiles(vault: string, read: { all: boolean }): SharedFile[] {
  return [...new Set([...lanesApplied(vault).map((lane) => lane.file), ...obsidianRecords(vault, undefined, read).map((record) => record.file)])];
}

function heldBack(path: string): boolean {
  return pathHeld(path) && !drainAllows(path);
}

/** Same turn as the backend call: the captured vault must still be the one executing. */
function canSubmit(vault: string, path?: string): boolean {
  if (writesSealed() || backendRoot() !== vault) return false;
  if (path && heldBack(path)) return false;
  return true;
}

/**
 * A create's key id. Its number (`seq`) is stored in its record and restored with it, so two
 * creates accepted for one path stay two records through a restart and a move (review r17).
 */
function createId(job: StructHandoff): string {
  return `${job.vault}\0${job.path}\0${job.kind}${job.seq !== undefined ? `\0${job.seq}` : ""}`;
}

function structRecord(job: StructHandoff): Record<string, unknown> {
  return { vault: job.vault, kind: job.kind, path: job.path, content: job.content, ...(job.seq !== undefined ? { seq: job.seq } : {}) };
}

/** A bytes job's key id: a replacement is one per file, a new file's write one per accepted write. */
function bytesKeyId(job: { vault: string; path: string; op: string; seq?: number }): string {
  return `${job.vault}\0${job.path}\0${job.op}${job.seq !== undefined ? `\0${job.seq}` : ""}`;
}

function bytesRecord(job: BytesHandoff): Record<string, unknown> {
  return { vault: job.vault, path: job.path, op: job.op, b64: job.b64, ...(job.seq !== undefined ? { seq: job.seq } : {}) };
}

/**
 * A record's number, from its body or else from its key (review r18): review r17's numbered
 * creates kept it only in the key (`vault\0path\0kind\0seq`).
 */
function seqOf(key: string, body: { seq?: unknown }): number | undefined {
  if (typeof body.seq === "number") return body.seq;
  const kind = itemKind(key);
  if (!kind) return undefined;
  let id: string;
  try { id = decodeURIComponent(key.slice(pageStoreOf(key).length + kind.length + 2)); } catch { return undefined; }
  const part = id.split("\0")[3];
  return part !== undefined && /^\d+$/.test(part) ? Number(part) : undefined;
}

type Retarget = (vault: string, under: (path: string) => boolean, swap: (path: string) => string) => void;
const retargetWatchers = new Set<Retarget>();
const discardWatchers = new Set<(vault: string, under: (path: string) => boolean) => void>();

/**
 * Note replays out, each with the path it writes now, from when the flush takes its record until
 * it has settled. A move or delete while one waits between tries (its conflict copy can take a
 * while) reaches it too: it writes the moved note, or stops, never the old name (S1208 RY review
 * r29). Writers of the note wait for every replay out at its path now (noteReplaying), and the
 * queue sends nothing else for that path meanwhile (S1208 RY review r30).
 */
interface Flight {
  vault: string;
  path: string;
  /** The path its record was taken at: a legacy blob's row names it. */
  from: string;
  dropped: boolean;
  /** The text being sent, while it is. */
  sending?: string;
  saved: NoteHandoff;
  done: Promise<void>;
}
const flights = new Set<Flight>();
const replaysAt = (vault: string, path: string) => [...flights].filter((flight) => flight.vault === vault && flight.path === path && !flight.dropped);

/**
 * A moved replay's stored record rewritten in place to name where it is now: a restart while it is
 * out replays the moved note, never the old name. Only while its key holds exactly this job's text
 * (its key is kept live while it flies); another payload there is that payload's, and a key holding
 * nothing has no record of it to replay (retired, or never stored). Done once confirmed by reading
 * it back (it leaves stalePath). Until then each durable commit (persistOwn) tries again and reports
 * failure, so a restart meanwhile isn't counted safe (S1208 RY review r30, r32, r33).
 */
function storeFlightPath(flight: Flight): void {
  const { saved } = flight;
  // A legacy blob's row isn't rewritten while it flies: the commit fails until the replay settles.
  if (!itemKind(saved.key)) return;
  // Storage that can't be had, or a key that can't be read, isn't a key holding nothing (review r33).
  const disk = storage();
  if (!disk) return;
  let held: string | null;
  try { held = disk.getItem(saved.key); } catch { return; }
  if (held === null) {
    stalePath.delete(saved);
    return;
  }
  // Its own text includes one written and not read back (review r33).
  if (held !== ownedNow(saved, saved.key)) return;
  ownItem(saved, saved.key, { ...noteRecord(saved), path: flight.path });
}

/**
 * A replay's record whose note was deleted, or that a later write passed: retired with the verified accounting of a landing
 * (its own bytes, the bytes it replaced, a legacy row), owed and retried while storage refuses, so
 * no restart replays it into a new file at the old name, or over the later write (S1208 RY review r30). True once settled.
 */
function dropRecord(saved: NoteHandoff, from: string): boolean {
  const raw = ownedNow(saved, saved.key);
  retireKey(saved.key, raw, (body) => ({ ...body, notes: (body.notes ?? []).filter((note) => !(note.vault === saved.vault && note.path === from && (note.gen ?? 0) <= saved.gen)) }));
  const row: Move | undefined = itemKind(saved.key) ? undefined : { key: saved.key, note: { vault: saved.vault, path: from, gen: saved.gen } };
  const mine = (entry: Owed) => entry.key === saved.key && entry.raw === raw;
  if (!owed.some(mine)) return settleOrOwe({ key: saved.key, raw, prior: ourTexts(saved, saved.key), vault: saved.vault, row });
  settleOwed();
  return !owed.some(mine);
}

/** Hear each discard of the queue's paths (a delete), in the same turn (S1208 RY review r29). */
export function onHandoffDiscard(hear: (vault: string, under: (path: string) => boolean) => void): () => void {
  discardWatchers.add(hear);
  return () => { discardWatchers.delete(hear); };
}

/**
 * Hear each move of the queue's paths, in the same turn (before the hold is released). A writer
 * still waiting to write a path (a Bases cell's write waiting its turn) follows it there, so it
 * writes the moved file, not the old path (S1208 RY review r25).
 */
export function onHandoffRetarget(hear: Retarget): () => void {
  retargetWatchers.add(hear);
  return () => { retargetWatchers.delete(hear); };
}

export function retargetHandoff(vault: string, under: (path: string) => boolean, swap: (path: string) => string): void {
  for (const hear of [...retargetWatchers]) {
    try { hear(vault, under, swap); } catch (err) { console.error("A writer could not follow a move", err); }
  }
  for (const flight of flights) if (!flight.dropped && flight.vault === vault && under(flight.path)) {
    flight.path = swap(flight.path);
    // Queued again, it still knows the path its legacy row names (review r34).
    if (!itemKind(flight.saved.key) && !legacyFrom.has(flight.saved)) legacyFrom.set(flight.saved, flight.from);
    stalePath.add(flight.saved);
    storeFlightPath(flight);
  }
  // Each record is moved with its new one written and confirmed before the old one goes, never
  // onto another payload's key (moveRecord, review r17, r18). One a newer snapshot at the
  // destination supersedes just goes.
  for (const saved of [...notes.values()]) {
    if (saved.vault !== vault || !under(saved.path)) continue;
    const from = saved.path;
    notes.delete(noteKey(saved.vault, saved.path));
    saved.path = swap(saved.path);
    const id = noteKey(saved.vault, saved.path);
    const prev = notes.get(id);
    if (prev && prev.gen > saved.gen) {
      const edit = (body: StoredHandoff) => ({
        ...body,
        notes: (body.notes ?? []).filter((note) => !(note.vault === vault && note.path === (legacyFrom.get(saved) ?? from) && (note.gen ?? 0) <= saved.gen)),
      });
      // Not settled (storage refused or couldn't be read): owed, as a landing's retirement is, so no
      // restart replays it at the old path (S1208 RY review r33).
      const raw = ownedNow(saved, saved.key);
      if (!retireKey(saved.key, raw, edit)) {
        const row: Move | undefined = itemKind(saved.key) ? undefined : { key: saved.key, note: { vault, path: legacyFrom.get(saved) ?? from, gen: saved.gen } };
        settleOrOwe({ key: saved.key, raw, prior: ourTexts(saved, saved.key), vault, row });
      }
      continue;
    }
    notes.set(id, saved);
    if (!itemKind(saved.key) && !legacyFrom.has(saved)) legacyFrom.set(saved, from);
    moveJob(saved, () => moveNoteRecord(saved, from));
  }
  for (const job of structural) if (job.vault === vault && under(job.path)) {
    job.path = swap(job.path);
    if (itemKind(job.key)) moveJob(job, () => { job.key = moveRecord(job, job.key, pageStoreOf(job.key), "s", createId(job), structRecord(job)); });
  }
  for (const job of bytesJobs) if (job.vault === vault && under(job.path)) {
    job.path = swap(job.path);
    if (itemKind(job.key)) moveJob(job, () => { job.key = moveRecord(job, job.key, pageStoreOf(job.key), "b", bytesKeyId(job), bytesRecord(job)); });
  }
  for (const job of propJobs) if (job.vault === vault && under(job.path)) {
    job.path = swap(job.path);
    if (itemKind(job.key)) {
      moveJob(job, () => {
        job.key = moveRecord(job, job.key, pageStoreOf(job.key), "p", `${job.vault}\0${job.path}\0${job.ord}`, { vault: job.vault, path: job.path, edit: job.edit, ord: job.ord });
      });
    }
  }
}

/**
 * A queued job's record moved to name its new path. Not confirmed (refused, not read back, or
 * storage couldn't be read): the job stays in stalePath, and each durable commit makes the move
 * again until it is, failing meanwhile (S1208 RY review r33). A job of this page's own keys is also
 * rewritten in place by every commit.
 */
function moveJob(job: object, move: () => void): void {
  stalePath.add(job);
  move();
  if (stalePath.has(job)) restage.set(job, move);
  else restage.delete(job);
}

/**
 * A queued note's record moved to name its path now: its item record moved (moveRecord), or a
 * legacy blob's note given its own item record. `from` is the path a legacy row names, if not
 * known already (S1208 RY review r33).
 */
function moveNoteRecord(saved: NoteHandoff, from: string): void {
  if (itemKind(saved.key)) {
    saved.key = moveRecord(saved, saved.key, pageStoreOf(saved.key), "n", noteKey(saved.vault, saved.path), noteRecord(saved));
    return;
  }
  // A legacy (single-record) note gets its own item record, written and confirmed first,
  // naming the legacy entry it replaces; then that entry is stripped (review r17, r18).
  const legacy = saved.key;
  const next = itemKey(pageStoreOf(legacy), "n", noteKey(saved.vault, saved.path));
  const before = keyMoves.get(next);
  keyMoves.set(next, [...(before ?? []), { key: legacy, note: { vault: saved.vault, path: legacyFrom.get(saved) ?? from, gen: saved.gen } }]);
  // A refused read counts as taken (review r19): the note keeps its legacy record, and the
  // other jobs still move. Storage that can't be had is too (review r33).
  const disk = storage();
  let free = false;
  try {
    const there = disk ? disk.getItem(next) : null;
    free = !!disk && (!holdsPayload(there) || triedAt(saved, next).includes(there!));
  } catch { free = false; }
  const attempt = !free ? "no" : ownItem(saved, next, noteRecord(saved)) ? "there" : settleAttempt(saved, next);
  if (attempt === "there") {
    saved.key = next;
    legacyFrom.delete(saved);
    return;
  }
  if (before) keyMoves.set(next, before);
  else keyMoves.delete(next);
  if (attempt === "unread") oweAttempt(saved, next);
}

/** The path a legacy blob's row names for a note moved before its own record could be written. */
const legacyFrom = new WeakMap<NoteHandoff, string>();

/**
 * For a discard (the file is gone): whatever the job's item key holds goes, as before review r18.
 * Storage that can't be had or read, or that refuses, isn't a key settled (S1208 RY review r33):
 * the retirement is owed, as a landing's is, with every text of the job's the key may hold, and
 * each flush and commit tries again; the job counts as pending meanwhile.
 */
function discardRecord(job: { key: string; vault: string; prior?: string[] }): void {
  const disk = storage();
  let held: string | null | undefined;
  try { held = disk ? disk.getItem(job.key) : undefined; } catch { held = undefined; }
  if (held !== undefined && retireKey(job.key, held ?? undefined)) return;
  const mine = ownedNow(job, job.key);
  const texts = [...new Set([...(ourTexts(job, job.key) ?? []), ...(mine !== undefined ? [mine] : []), ...(held ? [held] : [])])];
  settleOrOwe({ key: job.key, raw: undefined, prior: texts, vault: job.vault });
}

export function discardHandoff(vault: string, under: (path: string) => boolean): void {
  for (const hear of [...discardWatchers]) {
    try { hear(vault, under); } catch (err) { console.error("A writer could not follow a delete", err); }
  }
  // A replay out: it stops, and its record goes now, so a restart before it settles can't replay it.
  for (const flight of flights) if (!flight.dropped && flight.vault === vault && under(flight.path)) {
    flight.dropped = true;
    dropRecord(flight.saved, flight.from);
  }
  const legacy = new Set<string>();
  for (const saved of [...notes.values()]) {
    if (saved.vault !== vault || !under(saved.path)) continue;
    notes.delete(noteKey(saved.vault, saved.path));
    if (itemKind(saved.key)) discardRecord(saved);
    else {
      legacy.add(saved.key);
      // The row names the path from before a move its own record couldn't follow (review r34).
      const from = legacyFrom.get(saved);
      if (from !== undefined) settleOrOwe({ key: saved.key, vault, row: { key: saved.key, note: { vault, path: from, gen: saved.gen } } });
    }
  }
  for (let i = structural.length - 1; i >= 0; i--) if (structural[i].vault === vault && under(structural[i].path)) {
    const job = structural.splice(i, 1)[0];
    if (itemKind(job.key)) discardRecord(job);
    else legacy.add(job.key);
  }
  for (let i = bytesJobs.length - 1; i >= 0; i--) if (bytesJobs[i].vault === vault && under(bytesJobs[i].path)) {
    const job = bytesJobs.splice(i, 1)[0];
    if (itemKind(job.key)) discardRecord(job);
    else legacy.add(job.key);
  }
  for (let i = propJobs.length - 1; i >= 0; i--) if (propJobs[i].vault === vault && under(propJobs[i].path)) {
    const job = propJobs.splice(i, 1)[0];
    if (itemKind(job.key)) discardRecord(job);
    else legacy.add(job.key);
  }
  for (let i = copies.length - 1; i >= 0; i--) if (copies[i].vault === vault && (under(copies[i].from) || under(copies[i].path))) {
    const job = copies.splice(i, 1)[0];
    if (itemKind(job.key)) discardRecord(job);
    else legacy.add(job.key);
  }
  for (const key of legacy) {
    stripLegacy(key, (body) => ({
      ...body,
      notes: (body.notes ?? []).filter((note) => !(note.vault === vault && under(note.path))),
      structural: (body.structural ?? []).filter((job) => !(job.vault === vault && under(job.path))),
      bytes: (body.bytes ?? []).filter((job) => !(job.vault === vault && under(job.path))),
      props: (body.props ?? []).filter((job) => !(job.vault === vault && under(job.path))),
    }));
  }
}

export function vaultQuiet(): Promise<void> {
  return quiet;
}

function track<T>(work: Promise<T>): Promise<T> {
  const done = work.finally(() => {});
  const settled = done.then(() => {}, () => {});
  quiet = quiet.then(() => settled);
  return done;
}

function ownKey(kind: ItemKind, id: string): string {
  return itemKey(STORE, kind, id);
}

/** Whether `key` holds a .obsidian edit; "unread" when it can't be read, which isn't a no (S1208 RY review r34). */
function obsidianRecordKey(disk: Storage, key: string): boolean | "unread" {
  try {
    const raw = disk.getItem(key);
    return raw !== null && parseObsRecord(key, raw) !== null;
  } catch {
    return "unread";
  }
}

function persistOwn(): boolean {
  const disk = storage();
  if (!disk) return false;
  settleOwed();
  // A landed replacement whose superseded record could still replay is not kept (review r20).
  let ok = !owed.length;
  // A moved replay whose record may still name the old path: a restart now would replay it there.
  for (const flight of flights) if (!flight.dropped && stalePath.has(flight.saved)) {
    storeFlightPath(flight);
    if (stalePath.has(flight.saved)) ok = false;
  }
  const live = new Set<string>();
  const put = (key: string, value: object, job: object) => {
    live.add(key);
    knownKeys.add(key);
    if (!ownItem(job, key, value)) ok = false;
  };
  for (const note of notes.values()) {
    if (!note.key.startsWith(STORE + ".")) continue;
    put(note.key, noteRecord(note), note);
  }
  for (const config of configs.values()) {
    if (!config.key.startsWith(STORE + ".")) continue;
    put(config.key, { vault: config.vault, name: config.name, text: config.text }, config);
  }
  // .obsidian edits: records are written once, when accepted; ones storage refused are tried again.
  for (const lane of lanes.values()) {
    lane.unstored = lane.unstored.filter((record) => !storeRecord(record));
    if (lane.unstored.length) ok = false;
    // Applied ones an older record still stored keeps here: stored too, so a restart ends on the newest (review r35).
    retireApplied(lane);
    for (const record of lane.applied) if (!record.raw && !storeRecord(record)) ok = false;
  }
  for (const job of structural) {
    if (!job.key.startsWith(STORE + ".")) continue;
    put(job.key, structRecord(job), job);
  }
  for (const job of bytesJobs) {
    if (!job.key.startsWith(STORE + ".")) continue;
    put(job.key, bytesRecord(job), job);
  }
  for (const job of propJobs) {
    if (!job.key.startsWith(STORE + ".")) continue;
    put(job.key, { vault: job.vault, path: job.path, edit: job.edit, ord: job.ord }, job);
  }
  for (const job of copies) {
    if (!job.key.startsWith(STORE + ".")) continue;
    put(job.key, { vault: job.vault, from: job.from, path: job.path }, job);
  }
  // A queued job moved whose record isn't confirmed at its path yet (another page's key, a legacy
  // blob's row, or a write the puts above didn't confirm): its move is made again (review r33).
  for (const note of notes.values()) if (stalePath.has(note) && !restage.has(note) && !note.key.startsWith(STORE + ".")) restage.set(note, () => moveNoteRecord(note, note.path));
  for (const [job, move] of [...restage]) {
    const queued = [...notes.values()].includes(job as NoteHandoff) || structural.includes(job as StructHandoff) || bytesJobs.includes(job as BytesHandoff) || propJobs.includes(job as PropHandoff);
    if (!queued || !stalePath.has(job)) {
      restage.delete(job);
      continue;
    }
    move();
    if (stalePath.has(job)) ok = false;
    else restage.delete(job);
  }
  // A list of the keys that stopped part way can't show that none is left to go (review r33).
  const listed = { all: true };
  for (const key of storedKeys(disk, listed)) {
    if (!key.startsWith(STORE + ".")) continue;
    // A .obsidian record lives until a write acknowledges it, whoever's write it is.
    // One that can't be read may be the only copy of an edit: it stays, and the commit fails (review r34).
    const obsidian = itemKind(key) === "c" && !live.has(key) && obsidianRecordKey(disk, key);
    if (obsidian === "unread") ok = false;
    if (obsidian) continue;
    // A replay still waiting for the backend is the record's only owner (S1208 RA review r15).
    if (live.has(key) || flying.has(key)) continue;
    // A record a newer one still names (a move's source, a superseded payload) goes when that
    // newer one's write removes it, not before (review r19).
    if (waitingSource(key)) continue;
    // A record a move replaced, still there, keeps a tombstone here naming it (review r18).
    const left = settleKey(key);
    if (left.length) {
      if (!writeItem(key, { movedFrom: left })) ok = false;
    } else if (!dropKey(key)) ok = false;
  }
  if (!listed.all) ok = false;
  // A move made again above can leave an attempt still to be retired (review r34).
  if (owed.length) ok = false;
  if (ok && !releaseLosers()) ok = false;
  return ok;
}

/** Drop an older per-item copy of a note this page just committed. */
/**
 * Which of two records of one file follows the other (S1208 SK review r5, r6). A generation is
 * one page's count, so between two pages only a base says it: the record written over the
 * other's text follows it ("a" or "b"). Two pages' records with bases, neither written over the
 * other, are independent edits ("both"), and so are two pages' records of a board where either
 * has no base (one from before S1208 SK), or of a drawing (review r9: its saves carry no base):
 * neither may go unseen. Null: one page's records, or two
 * notes with no base to tell by; the generation decides, as before.
 */
type Ancestry = "a" | "b" | "both" | null;
function ancestry(a: { text?: unknown; base?: unknown; path?: unknown }, b: { text?: unknown; base?: unknown }, keyA: string, keyB: string): Ancestry {
  const page = (key: string) => key.slice(HANDOFF_PREFIX.length).split(".")[0];
  if (!keyA.startsWith(HANDOFF_PREFIX) || !keyB.startsWith(HANDOFF_PREFIX) || page(keyA) === page(keyB)) return null;
  if (typeof a.text !== "string" || typeof b.text !== "string") return null;
  // Runs while the stored queue loads, before this module's later constants exist.
  const form = (text: string) => normalizeLineBreaks(text.startsWith("\uFEFF") ? text.slice(1) : text);
  const ta = form(a.text), tb = form(b.text);
  if (ta === tb) return null;
  if (typeof b.base === "string" && form(b.base) === ta) return "b";
  if (typeof a.base === "string" && form(a.base) === tb) return "a";
  if (typeof a.base === "string" && typeof b.base === "string") return "both";
  return typeof a.path === "string" && UNMERGED.test(a.path) ? "both" : null;
}

/** True when record `a` may retire record `b` of the same file: it follows it, by base or generation. */
function supersedes(a: { text?: unknown; base?: unknown; path?: unknown; gen?: number }, b: { text?: unknown; base?: unknown; gen?: number }, keyA: string, keyB: string): boolean {
  const order = ancestry(a, b, keyA, keyB);
  return order === "a" || order === null && (a.gen ?? 0) >= (b.gen ?? 0);
}

function releaseLosers(): boolean {
  const mine = [...notes.values()].filter((note) => note.key.startsWith(STORE + "."));
  if (!mine.length) return true;
  const disk = storage();
  if (!disk) return false;
  let ok = true;
  // A list that stopped part way, or an older copy that won't go, leaves one that could replay (review r34).
  const listed = { all: true };
  const keys = storedKeys(disk, listed);
  if (!listed.all) ok = false;
  for (const key of keys) {
    if (key.startsWith(STORE + ".")) continue;
    if (itemKind(key) === "n") {
      // A read that throws leaves that record as it is, and the commit isn't counted done (review r33).
      let raw: string | null;
      try { raw = disk.getItem(key); } catch { ok = false; continue; }
      if (!raw) continue;
      let other: { vault?: string; path?: string; gen?: number; text?: string; base?: string };
      try { other = JSON.parse(raw) as { vault?: string; path?: string; gen?: number; text?: string; base?: string }; } catch { continue; }
      const hit = mine.find((note) => note.vault === other.vault && note.path === other.path && supersedes(note, other, note.key, key));
      let again: string | null;
      try { again = disk.getItem(key); } catch { ok = false; continue; }
      if (!hit || again !== raw) continue;
      // A record that still names a move's source stays (review r19, r20): the newer note's record
      // names it instead, so no load replays it or its source, and it goes once they are gone.
      // Nothing is written in another page's key, so a refused write there cannot lose a marker.
      const left = movesOf((other as { movedFrom?: unknown }).movedFrom).filter((move) => move.key !== key && !moveDone(move, disk));
      if (left.length) {
        const mark: Move = { key, raw };
        keyMoves.set(hit.key, [...(keyMoves.get(hit.key) ?? []).filter((move) => move.key !== key || move.raw !== raw), mark]);
        // Refused (the record with the older one's text is too big, say): not kept (review r21).
        // The mark stays on the key, so the next commit and the acknowledgement try again.
        if (!ownItem(hit, hit.key, noteRecord(hit))) ok = false;
        continue;
      }
      try { disk.removeItem(key); } catch { ok = false; }
      continue;
    }
    if (itemKind(key)) continue;
    stripLegacy(key, (body) => ({
      ...body,
      notes: (body.notes ?? []).filter((note) => !mine.some((ours) => ours.vault === note.vault && ours.path === note.path && supersedes(ours, note, ours.key, key))),
    }));
  }
  return ok;
}

function sendNote(path: string, text: string, expected?: DiskVersion, vault?: string, approved?: string[]): Promise<void> {
  if (!expected) return api.writeNote(path, text);
  if (approved !== undefined) return api.writeNote(path, text, expected, vault, approved);
  if (vault !== undefined) return api.writeNote(path, text, expected, vault);
  return api.writeNote(path, text, expected);
}

function noteRecord(note: NoteHandoff): { vault: string; path: string; text: string; gen: number; expected?: DiskVersion; approved?: string[]; base?: string } {
  const body: { vault: string; path: string; text: string; gen: number; expected?: DiskVersion; approved?: string[]; base?: string } = {
    vault: note.vault,
    path: note.path,
    text: note.text,
    gen: note.gen,
  };
  if (note.expected) body.expected = note.expected;
  if (note.approved) body.approved = note.approved;
  if (note.base !== undefined && !note.expected) body.base = note.base;
  return body;
}

function diskVersionOf(value: unknown): DiskVersion | undefined {
  if (!value || typeof value !== "object") return undefined;
  const version = value as DiskVersion;
  if (typeof version.mtime_ms !== "number" || typeof version.size !== "number" || typeof version.dev !== "number" || typeof version.ino !== "number") return undefined;
  return { mtime_ms: version.mtime_ms, size: version.size, dev: version.dev, ino: version.ino };
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return undefined;
  return value;
}

/**
 * The key this page stores a note's record under: the one its queued record has, else the note's own,
 * or the next numbered one while another job owns that (S1208 RY review r31). A replay moved away
 * from the path keeps its key while it is out, and a note queued meanwhile under the old name could
 * otherwise write over the moved note's only record.
 */
function noteStoreKey(vault: string, path: string): string {
  const id = noteKey(vault, path), prev = notes.get(id);
  if (prev && prev.key.startsWith(STORE + ".") && itemKind(prev.key) === "n") return prev.key;
  const taken = new Set<string>();
  for (const [other, note] of notes) if (other !== id) taken.add(note.key);
  for (const flight of flights) if (noteKey(flight.vault, flight.path) !== id) taken.add(flight.saved.key);
  let key = ownKey("n", id);
  for (let n = 1; taken.has(key); n++) key = ownKey("n", `${id}\0~${n}`);
  return key;
}

/** `follows`: `saved` was made from the queued record itself (writeNoteFrom), so it is that record's successor. */
function rememberNote(saved: NoteHandoff, write = true, follows = false): void {
  const id = noteKey(saved.vault, saved.path);
  const prev = notes.get(id);
  const key = noteStoreKey(saved.vault, saved.path);
  // A record of another page that this one loaded is not older or newer by its generation, but
  // by its base (S1208 SK review r5, r6). Independent edits: it is kept as a copy.
  const order = !prev ? null : follows ? "b" : ancestry(prev, saved, prev.key, key);
  if (prev && order === "both") keepAside(prev, ownedNow(prev, prev.key));
  else if (prev && (order === "a" || order === null && prev.gen > saved.gen)) return;
  notes.set(id, { ...saved, key, notify: saved.notify ?? prev?.notify });
  if (write) persistOwn();
}

function rememberConfig(saved: ConfigHandoff, write = true): void {
  if (isObsidian(saved.name)) {
    // Edits, never a snapshot: they join the file's lane after those already waiting.
    const edits = decodeChanges(saved.text);
    if (edits) stageObsidianEdits(saved.vault, saved.name.slice(OBSIDIAN.length) as SharedFile, edits);
    return;
  }
  const id = configKey(saved.vault, saved.name);
  const text = saved.text;
  configs.set(id, { ...saved, text, key: ownKey("c", id) });
  if (write) persistOwn();
}

/**
 * One durable commit of every accepted generation for `vault`.
 * False means the record was not acknowledged: the caller must keep the page.
 */
export function preserveAccepted(vault: string): boolean {
  if (!vault) return false;
  for (const snap of captureDirty()) {
    rememberNote({ vault, path: snap.path, text: snap.text, gen: snap.gen, key: STORE, expected: snap.expected, approved: snap.approved, base: snap.base }, false);
  }
  for (const cfg of captureConfig()) rememberConfig({ vault, name: cfg.name, text: cfg.text, key: STORE }, false);
  return persistOwn();
}

/**
 * Independent edits of one file from two pages (S1208 SK review r5): the one that replays is
 * written over its base, and `loser` is kept as a conflicted copy, created through the journal.
 * The copy's record names `loser`'s record, so that one is removed once the copy's record is
 * stored (or its create lands), and a load before that still finds and keeps it.
 */
function keepAside(loser: NoteHandoff, raw?: string): void {
  const slash = loser.path.lastIndexOf("/"), dot = loser.path.lastIndexOf(".");
  const job: StructHandoff = { vault: loser.vault, kind: "note", path: `${conflictCopyStem(loser.path, new Date())}${dot > slash ? loser.path.slice(dot) : ""}`, content: loser.text, key: "", seq: ++createSeq };
  job.key = ownKey("s", createId(job));
  structural.push(job);
  const move: Move | null = itemKind(loser.key)
    ? (raw !== undefined ? { key: loser.key, raw } : null)
    : { key: loser.key, note: { vault: loser.vault, path: legacyFrom.get(loser) ?? loser.path, gen: loser.gen } };
  if (move) keyMoves.set(job.key, [move]);
}

/**
 * A board handed off with no base (S1208 SK review r6): one from before S1208 SK, or one whose
 * page never read it, and any drawing (review r8: its saves carry no base). Nothing says whether the board on disk is older or newer, so a board on
 * disk with other text stays, and this one is kept as a conflicted copy beside it. A board that
 * can't be read is created only if it is still missing (a create refuses an existing file).
 */
async function replayUnbasedBoard(flight: Flight, text: string): Promise<{ written: string } | "dropped" | { text: string }> {
  for (;;) {
    const path = flight.path;
    let disk: string | null = null;
    try { disk = await api.readNote(path); } catch { /* missing, or it can't be read: the create tells */ }
    // Moved, deleted or held while it was read, as a note's replay is (S1208 RY review r29).
    if (flight.dropped) return "dropped";
    if (!canSubmit(flight.vault, flight.path)) return { text };
    if (flight.path !== path) continue;
    if (disk === null) await api.createNote(path, text, flight.vault);
    else if (editorForm(disk) !== editorForm(text)) {
      if (!boardCopier) throw new Error(`No place yet to keep the handed-off board ${path}`);
      if (await boardCopier(path, text) !== true) throw new Error(`The handed-off board ${path} is not kept yet`);
    }
    return { written: text };
  }
}

function takeNote(key: string, note: { vault?: string; path?: string; text?: string; gen?: number; expected?: unknown; approved?: unknown; base?: unknown } | undefined, raw?: string): void {
  if (!note || typeof note.vault !== "string" || typeof note.path !== "string" || typeof note.text !== "string") return;
  const id = noteKey(note.vault, note.path);
  const expected = diskVersionOf(note.expected);
  const approved = stringList(note.approved);
  const next: NoteHandoff = {
    vault: note.vault,
    path: note.path,
    text: note.text,
    gen: note.gen ?? 0,
    key,
    ...(expected ? { expected } : {}),
    ...(approved ? { approved } : {}),
    ...(!expected && typeof note.base === "string" ? { base: note.base } : {}),
  };
  const prev = notes.get(id);
  if (raw !== undefined) owned.set(next, raw);
  // Two records of one note: the newer generation replays, and its key names the older record,
  // so its acknowledgement retires that one or leaves a tombstone naming it (review r21). Else
  // the older could load at a later restart, once the newer one was acknowledged away.
  const record = (job: NoteHandoff, text?: string): Move | null =>
    itemKind(job.key) ? (text !== undefined ? { key: job.key, raw: text } : null) : { key: job.key, note: { vault: job.vault, path: job.path, gen: job.gen } };
  const mark = (winner: NoteHandoff, loser: Move | null) => {
    if (!loser || !itemKind(winner.key) || loser.key === winner.key) return;
    const id = JSON.stringify(loser);
    keyMoves.set(winner.key, [...(keyMoves.get(winner.key) ?? []).filter((move) => JSON.stringify(move) !== id), loser]);
  };
  // Between two pages the base says which follows the other (S1208 SK review r6), never the
  // generation; independent edits: the newer generation replays, the other is kept aside.
  const order = prev ? ancestry(prev, next, prev.key, next.key) : null;
  if (prev && (order === "a" || (order === null || order === "both") && prev.gen > next.gen)) {
    if (order === "both") keepAside(next, raw);
    else mark(prev, record(next, raw));
    return;
  }
  if (prev) {
    if (order === "both") keepAside(prev, owned.get(prev));
    else mark(next, record(prev, owned.get(prev)));
  }
  notes.set(id, next);
}

function loadStored(): void {
  const disk = storage();
  if (!disk) return;
  // A list that stops part way, or a record that can't be read, could hide the record that names
  // another as moved or superseded, which would then replay at its old path: nothing is loaded, and
  // every record stays for the next load (S1208 RY review r33).
  const listed = { all: true };
  const keys = storedKeys(disk, listed);
  if (!listed.all) return;
  // Read once, all of it: the markers and the records loaded come from the same texts (review r34).
  const records = new Map<string, string>();
  for (const key of keys) {
    try {
      const raw = disk.getItem(key);
      if (raw !== null) records.set(key, raw);
    } catch (err) {
      console.error("The saved queue could not be read; it is kept for the next start", err);
      return;
    }
  }
  // Records a move replaced and could not remove are not loaded (review r18).
  const moved = settleMoves(records);
  // Legacy rows a stored record names (a moved note, a superseded replacement) are skipped too.
  const legacyMoved = (key: string, note: { vault?: string; path?: string; gen?: number }) =>
    moved.legacy.some((move) => move.key === key && !!legacyHit(move).notes?.(note));
  const legacyBytesMoved = (key: string, row: { vault?: string; path?: string; op?: string; b64?: string }) =>
    moved.legacy.some((move) => move.key === key && !!legacyHit(move).bytes?.(row));
  for (const [key, raw] of records) {
    knownKeys.add(key);
    if (moved.keys.has(key)) continue;
    let saved: RawHandoff | null = null;
    try { saved = JSON.parse(raw) as RawHandoff; } catch { saved = null; }
    if (!saved || typeof saved !== "object") continue;
    const kind = itemKind(key);
    // Each job owns the text it was loaded from (review r16).
    const load = <T extends object>(job: T): T => { owned.set(job, raw); return job; };
    if (kind === "n") { takeNote(key, saved, raw); continue; }
    if (kind === "c") {
      if (typeof saved.vault !== "string" || typeof saved.name !== "string" || typeof saved.text !== "string") continue;
      // .obsidian records stay in storage: every write reads them there (obsidianRecords).
      if (isObsidian(saved.name)) continue;
      const id = configKey(saved.vault, saved.name);
      if (!configs.has(id)) configs.set(id, load({ vault: saved.vault, name: saved.name, text: saved.text, key }));
      continue;
    }
    if (kind === "s") {
      if ((saved.kind !== "note" && saved.kind !== "folder") || typeof saved.path !== "string" || typeof saved.vault !== "string") continue;
      const seq = seqOf(key, saved);
      structural.push(load({ vault: saved.vault, kind: saved.kind, path: saved.path, content: saved.content ?? "", key, ...(seq !== undefined ? { seq } : {}) }));
      continue;
    }
    if (kind === "b") {
      if ((saved.op !== "write" && saved.op !== "replace") || typeof saved.path !== "string" || typeof saved.b64 !== "string" || typeof saved.vault !== "string") continue;
      const seq = saved.op === "write" ? seqOf(key, saved) : undefined;
      bytesJobs.push(load({ vault: saved.vault, path: saved.path, op: saved.op, b64: saved.b64, key, ...(seq !== undefined ? { seq } : {}) }));
      continue;
    }
    if (kind === "p") { takeProp(key, saved, raw); continue; }
    if (kind === "y") {
      if (typeof saved.vault !== "string" || typeof saved.from !== "string" || typeof saved.path !== "string") continue;
      copies.push(load({ vault: saved.vault, from: saved.from, path: saved.path, key }));
      continue;
    }
    for (const note of saved.notes ?? []) if (!note || !legacyMoved(key, note)) takeNote(key, note);
    for (const config of saved.configs ?? []) {
      if (!config || typeof config.vault !== "string" || typeof config.name !== "string" || typeof config.text !== "string") continue;
      // The single-record form predates .obsidian edits; it never holds them.
      if (isObsidian(config.name)) continue;
      const id = configKey(config.vault, config.name);
      if (!configs.has(id)) configs.set(id, { vault: config.vault, name: config.name, text: config.text, key });
    }
    for (const job of saved.structural ?? []) {
      if (!job || (job.kind !== "note" && job.kind !== "folder") || typeof job.path !== "string" || typeof job.vault !== "string") continue;
      structural.push({ vault: job.vault, kind: job.kind, path: job.path, content: job.content ?? "", key });
    }
    for (const job of saved.bytes ?? []) {
      if (!job || (job.op !== "write" && job.op !== "replace") || typeof job.path !== "string" || typeof job.b64 !== "string" || typeof job.vault !== "string") continue;
      if (legacyBytesMoved(key, job)) continue;
      bytesJobs.push({ vault: job.vault, path: job.path, op: job.op, b64: job.b64, key });
    }
    for (const job of saved.props ?? []) takeProp(key, job);
  }
  propJobs.sort((a, b) => a.ord - b.ord);
}

function takeProp(key: string, saved: { vault?: string; path?: string; edit?: unknown; ord?: number } | undefined, raw?: string): void {
  if (!saved || typeof saved.path !== "string" || typeof saved.vault !== "string") return;
  const ord = typeof saved.ord === "number" ? saved.ord : ++propSeq;
  if (ord > propSeq) propSeq = ord;
  const job: PropHandoff = { vault: saved.vault, path: saved.path, edit: saved.edit, ord, key };
  if (raw !== undefined) owned.set(job, raw);
  propJobs.push(job);
}

loadStored();

function clearRetry(): void {
  clearTimeout(retryTimer);
  retryTimer = 0;
  retryAttempt = 0;
}

function scheduleRetry(): void {
  if (retryTimer || writesSealed() || (!handoffPending() && !obsidianPending(backendRoot()))) return;
  if (typeof window === "undefined") return;
  const wait = retryDelay(retryAttempt);
  retryAttempt += 1;
  retryTimer = window.setTimeout(() => {
    retryTimer = 0;
    void flushHandoff();
  }, wait);
}

function encodeBytes(bytes: Uint8Array): string {
  const parts: string[] = [];
  const size = 0x8000;
  for (let i = 0; i < bytes.length; i += size) {
    parts.push(String.fromCharCode(...bytes.subarray(i, Math.min(i + size, bytes.length))));
  }
  return btoa(parts.join(""));
}

function decodeBytes(b64: string): Uint8Array {
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** The save found a newer file and did not replace it. */
const CHANGED_SINCE_READ = "note-changed-since-read\n";

/**
 * The text on disk when an ordinary save was refused because the note was no longer the text
 * the page last read or wrote (S1208 RA), or null for any other error.
 */
export function changedSinceRead(err: unknown): string | null {
  const message = err instanceof Error ? err.message : String(err);
  // Only the reply's own first line says what it is. The note text after it is the other
  // writer's and may contain any words, these included (S1208 RA review r2).
  return message.startsWith(CHANGED_SINCE_READ) ? message.slice(CHANGED_SINCE_READ.length) : null;
}

const editorForm = (text: string) => normalizeLineBreaks(text.startsWith("\uFEFF") ? text.slice(1) : text);

/** Keeps another writer's version as a new note next to `path`; returns the copy's path. */
type ConflictCopier = (path: string, text: string) => Promise<string>;

/** Without a page to show it (tests, early start): a numbered name, retried on a real collision. */
const plainCopier: ConflictCopier = async (path, text) => {
  const slash = path.lastIndexOf("/"), dot = path.lastIndexOf(".");
  const stem = conflictCopyStem(path, new Date()), ext = dot > slash ? path.slice(dot) : "";
  for (let n = 1; ; n++) {
    const copy = `${stem}${n > 1 ? ` ${n}` : ""}${ext}`;
    try {
      await api.createNote(copy, text);
      return copy;
    } catch (err) {
      if (n >= 50 || !/already exists/i.test(String(err))) throw err;
    }
  }
};

let conflictCopier: ConflictCopier = plainCopier;

/** The workspace's copier: it shows the copy in the explorer and tells the user. */
export function setConflictCopier(fn: ConflictCopier | null): void {
  conflictCopier = fn ?? plainCopier;
}

type BoardCopier = (path: string, text: string) => true | Promise<boolean>;
let boardCopier: BoardCopier | null = null;

/**
 * Where a replayed board that meets a newer board on disk is kept (S1208 SK review r4): as its
 * own conflicted copy (fileOps.keepCanvasCopy). True, or a promise of true, once it is kept.
 */
export function setBoardCopier(fn: BoardCopier | null): void {
  boardCopier = fn;
}

export function keepConflictCopy(path: string, text: string): Promise<string> {
  return conflictCopier(path, text);
}

/**
 * Write `text` over `base` only, for a writer with no editor open on the note (a replayed queued
 * save, a link update): the same rule as an editor save. A newer version from another writer is
 * merged by lines; where both changed the same lines this writer's lines are kept and the other
 * version is kept first as a conflicted copy. Nothing is replaced unseen.
 */
export async function writeOverBase(path: string, text: string, base: string): Promise<void> {
  for (let tries = 0; ; tries++) {
    try {
      await api.writeNote(path, text, undefined, undefined, undefined, base);
      return;
    } catch (err) {
      // Written; another writer's version is kept as a copy beside it.
      if (keptOtherVersion(err) !== null) return;
      const found = changedSinceRead(err);
      if (found === null || tries >= 4) throw err;
      const merged = await mergeOnto(path, text, base, found);
      if (merged === "kept") return;
      if (!merged) throw err;
      ({ text, base } = merged);
    }
  }
}

/**
 * A queued note's replay over its base, as writeOverBase, at the flight's path as it is when each try
 * is sent. After a merge (its conflict copy can take a while): "dropped" if the note was deleted
 * meanwhile, or the merged text to queue again if the path is held or the vault can't take it now
 * (S1208 RY review r29).
 */
async function replayOverBase(flight: Flight, text: string, base: string): Promise<{ written: string } | "dropped" | { text: string; base: string }> {
  for (let tries = 0; ; tries++) {
    try {
      await api.writeNote(flight.path, text, undefined, undefined, undefined, base);
      return { written: text };
    } catch (err) {
      if (keptOtherVersion(err) !== null) return { written: text };
      const found = changedSinceRead(err);
      if (found === null || tries >= 4) throw err;
      const merged = await mergeOnto(flight.path, text, base, found);
      if (flight.dropped) return "dropped";
      if (merged === "kept") return { written: text };
      if (!merged) throw err;
      ({ text, base } = merged);
      if (!canSubmit(flight.vault, flight.path)) return { text, base };
    }
  }
}

/**
 * `text`'s changes from `base` merged onto `found`, the note's text now; a conflict keeps `found` as a copy.
 * A board is JSON, not lines (S1208 SK review r4): a newer board that only moved file cards takes
 * this board's text on the new paths; any other is kept, and this board is kept as a conflicted
 * copy beside it ("kept"). Null until that copy is kept: the record replays again.
 */
async function mergeOnto(path: string, text: string, base: string, found: string): Promise<{ text: string; base: string } | "kept" | null> {
  if (/\.canvas$/i.test(path)) {
    const moved = filePathMoves(editorForm(base), found);
    if (moved) return { text: applyFileMoves(text, moved) ?? text, base: found };
    return boardCopier && await boardCopier(path, text) === true ? "kept" : null;
  }
  // Compared and merged in editor form (no BOM, "\n" breaks), as the backend compares; it
  // writes the note's own line breaks and BOM back.
  const local = editorForm(text);
  const { changes, conflicts } = merge3(editorForm(base), local, found);
  if (conflicts) await keepConflictCopy(path, found);
  return { text: changes.apply(Text.of(local.split("\n"))).toString(), base: found };
}

/**
 * A note's text made from `start`: pendingNote's record, or the note as read (`start.base`)
 * (S1208 RY review r26 to r28). "stale" when that is no longer the note's state in this turn, or the
 * note changed under a direct write: the caller makes its change again from what is there now.
 * - From a record: the text takes the record's place in the queue, with its guards, and a flush
 *   sends it. One writer, the queue's replay, then sends either: after a replay of the record still
 *   out, and the landing retires both records as any replay's does (verified, owed when storage
 *   refuses). A newer record queued meanwhile isn't replaced.
 * - From the note as read: sent over that text, or queued with it as base if the vault can't take
 *   it now. A queued record that appears meanwhile is left alone.
 */
export async function writeNoteFrom(path: string, text: string, start: PendingNote, notify?: (text: string, path: string) => void, source = sourceVault()): Promise<"queued" | "sent" | "stale"> {
  const id = noteKey(source, path), from = start.from as NoteHandoff | undefined;
  if (replaysAt(source, path).length || (from ? notes.get(id) !== from || liveNote(source, path) !== from : liveNote(source, path) !== undefined)) return "stale";
  if (from) {
    const guards = from.expected ? { expected: from.expected, ...(from.approved ? { approved: from.approved } : {}) } : from.base !== undefined ? { base: from.base } : {};
    // Above the record's own generation: one loaded from another page's clock can be higher.
    const gen = bumpPathGenAbove(path, from.gen), key = noteStoreKey(source, path);
    // A record stored under another key (another page's, or a legacy one) is named by this one, so
    // this one's landing retires it, as a load's newer record does.
    const mine = ownedNow(from, from.key);
    if (from.key !== key) {
      const loser: Move | null = itemKind(from.key) ? (mine !== undefined ? { key: from.key, raw: mine } : null) : { key: from.key, note: { vault: from.vault, path: from.path, gen: from.gen } };
      if (loser) keyMoves.set(key, [...(keyMoves.get(key) ?? []).filter((move) => JSON.stringify(move) !== JSON.stringify(loser)), loser]);
    }
    // Under the same key, storage can refuse this one and keep the record's bytes: its landing retires them too.
    const prior = from.key === key ? [...(ourTexts(from, from.key) ?? []), ...(mine !== undefined ? [mine] : [])] : undefined;
    rememberNote({ vault: source, path, text, gen, notify, key: STORE, ...guards, ...(prior?.length ? { prior } : {}) }, true, true);
    const queued = notes.get(id);
    if (queued?.gen !== gen || queued.text !== text) throw Error(`The change to ${path} could not be queued`);
    if (!canSubmit(source, path)) return "queued";
    await flushHandoff();
    return notes.get(id) === queued || replaysAt(source, path).length ? "queued" : "sent";
  }
  const base = start.base !== undefined ? editorForm(start.base) : undefined;
  if (!canSubmit(source, path)) {
    rememberNote({ vault: source, path, text, gen: bumpPathGen(path), notify, key: STORE, ...(base !== undefined ? { base } : {}) });
    if (notes.get(id)?.text !== text) throw Error(`The change to ${path} could not be queued`);
    return "queued";
  }
  try {
    await track(base !== undefined ? api.writeNote(path, text, undefined, undefined, undefined, base) : api.writeNote(path, text));
  } catch (err) {
    // Written, with another writer's version kept beside it as a copy.
    if (keptOtherVersion(err) === null) {
      if (changedSinceRead(err) !== null) return "stale";
      throw err;
    }
  }
  try { notify?.(text, path); } catch { /* the bytes landed; a listener can fail on its own */ }
  return "sent";
}

const KEPT_OTHER = "note-saved-other-kept\n";

/**
 * The conflicted copy's path when an ordinary save was written but the backend found that
 * another writer had replaced the base just before, and kept that version as a copy (S1208 RA
 * review r3). The save itself succeeded. Null for any other reply.
 */
export function keptOtherVersion(err: unknown): string | null {
  const message = err instanceof Error ? err.message : String(err);
  return message.startsWith(KEPT_OTHER) ? message.slice(KEPT_OTHER.length) : null;
}

/** A restore save refused because the file changed. Read from the start of the reply only. */
export function isDiskConflict(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.startsWith("note-changed-on-disk");
}

/**
 * `base`: the text the editor last read or wrote. The backend then refuses (`changedSinceRead`)
 * to replace any other text. A queued write keeps it, so its replay is guarded the same way.
 */
export async function writeVaultNote(path: string, text: string, notify?: () => void, gen?: number, source = sourceVault(), expected?: DiskVersion, vault?: string, approved?: string[], base?: string): Promise<"queued" | "sent"> {
  const version = gen ?? bumpPathGen(path);
  if (!canSubmit(source, path)) {
    rememberNote({ vault: source, path, text, gen: version, notify, key: STORE, expected, approved, ...(base !== undefined && !expected ? { base } : {}) });
    return "queued";
  }
  await track(base !== undefined && !expected ? api.writeNote(path, text, undefined, undefined, undefined, base) : sendNote(path, text, expected, vault, approved));
  try { notify?.(); } catch { /* the bytes landed; a listener can fail on its own */ }
  return "sent";
}

/**
 * A window that started with no vault (S1208 SI review r7): the first launch was dismissed, and
 * the backend refuses every vault-scoped read and write ("no vault open"). Its settings have
 * nowhere to go, so they are kept in this window's memory only. `tell` says so once, at the first
 * change. Nothing is written, retried, recorded or handed off, so no save is left pending to hold
 * up opening a vault, and nothing can land in the vault the window opens next.
 */
let inMemory: { tell(): void } | null = null;
export function keepSettingsInMemory(tell: () => void): void {
  let told = false;
  inMemory = { tell: () => { if (!told) { told = true; tell(); } } };
}

export async function writeVaultConfig(name: string, text: string, source = sourceVault()): Promise<"queued" | "sent"> {
  if (inMemory) {
    inMemory.tell();
    return "sent";
  }
  if (!canSubmit(source)) {
    rememberConfig({ vault: source, name, text, key: STORE });
    return "queued";
  }
  await track(api.writeConfig(name, text));
  return "sent";
}

export function queueVaultCreate(kind: "note" | "folder", path: string, content = "", source = sourceVault()): Promise<FileEntry> {
  return journalVaultCreate(kind, path, content, source).landed;
}

/**
 * As `queueVaultCreate`, and whether this create's own record is in the write journal now
 * (S1208 SK review r4): when storage refused it, only `landed` keeps it, so a caller that must
 * not lose the content waits for that.
 */
export function journalVaultCreate(kind: "note" | "folder", path: string, content = "", source = sourceVault()): { journaled: boolean; landed: Promise<FileEntry> } {
  let job!: StructHandoff;
  const landed = new Promise<FileEntry>((resolve) => {
    job = { vault: source, kind, path, content, key: "", seq: ++createSeq, resolve };
    job.key = ownKey("s", createId(job));
    structural.push(job);
    persistOwn();
  });
  return { journaled: owned.has(job), landed };
}

/** Attachment or export bytes. The captured `source` is checked again at submission. */
export function submitBytes(source: string, path: string, bytes: Uint8Array, op: "write" | "replace"): Promise<void> {
  const file = bytesId(source, path);
  // A replacement waits behind an older one for the same file, queued or out (review r18): it
  // goes through the queue then, superseding what is queued, and the replay keeps the order.
  // So does one behind a landed replacement still owed (review r21): it takes over that one's
  // retirement, and is not done before it.
  const owedFor = () => owed.filter((entry) => entry.job && entry.job.vault === source && entry.job.path === path && entry.job.op === "replace");
  const behind = op === "replace" && (bytesOut.has(file) || bytesJobs.some((job) => job.vault === source && job.path === path && job.op === "replace") || owedFor().length > 0);
  if (canSubmit(source, path) && !behind) {
    bytesOut.set(file, (bytesOut.get(file) ?? 0) + 1);
    const work = op === "replace" ? api.replaceFileBytes(path, bytes) : api.writeFileBytes(path, bytes);
    return track(work).then(() => { if (op === "write") landedNew.add(file); }).finally(() => { outDone(file); });
  }
  return new Promise((resolve) => {
    const job: BytesHandoff = { vault: source, path, op, b64: encodeBytes(bytes), key: "", resolve, ...(op === "write" ? { seq: ++createSeq } : {}) };
    job.key = ownKey("b", bytesKeyId(job));
    // A replacement supersedes older replacements of the same file still queued (review r17):
    // it is the one stored and sent, and the older callers are done. A new file's write is
    // never superseded: each accepted write is its own record and its own payload (review r18).
    const older = op === "replace" ? bytesJobs.filter((other) => other.vault === source && other.path === path && other.op === "replace") : [];
    for (const other of older) bytesJobs.splice(bytesJobs.indexOf(other), 1);
    if (op === "replace") {
      for (const entry of owedFor()) {
        owed.splice(owed.indexOf(entry), 1);
        older.push(entry.job!);
      }
    }
    bytesJobs.push(job);
    for (const other of older) supersede(other, job);
    persistOwn();
    if (canSubmit(source, path)) void flushHandoff();
  });
}

/**
 * `older`, a replacement of the same file, is superseded by `newer` (S1208 RA review r19, r20).
 * Its record goes only once the newer one is stored: the newer record names it as a move does
 * (keyMoves; a legacy blob's row by its content), so its write removes it, a refused one leaves
 * it, and a load skips it while the newer record is there. The older caller is done when the
 * newer bytes land and the older record is retired or durably named (retireLanded).
 */
function supersede(older: BytesHandoff, newer: BytesHandoff): void {
  const raw = ownedNow(older, older.key);
  const marks: Move[] = [];
  if (older.key !== newer.key && itemKind(older.key)) {
    for (const text of [...(ourTexts(older, older.key) ?? []), ...(raw !== undefined ? [raw] : [])]) marks.push({ key: older.key, raw: text });
    // What the older key still names (a landed one's owed records) is the newer one's too (r21).
    marks.push(...(keyMoves.get(older.key) ?? []));
  } else if (!itemKind(older.key)) {
    marks.push({ key: older.key, bytes: { vault: older.vault, path: older.path, op: older.op, b64: older.b64 } });
  }
  if (marks.length) {
    const ids = new Set(marks.map((move) => JSON.stringify(move)));
    keyMoves.set(newer.key, [...(keyMoves.get(newer.key) ?? []).filter((move) => !ids.has(JSON.stringify(move))), ...marks]);
  }
  // Under the same key, a refused newer write leaves the older text there: the newer one's
  // landing must still retire it.
  if (older.key === newer.key) newer.prior = [...(newer.prior ?? []), ...(ourTexts(older, older.key) ?? []), ...(raw !== undefined ? [raw] : [])];
  const done = newer.resolve;
  newer.resolve = () => {
    done?.();
    older.resolve?.();
  };
}

/**
 * A payload that landed while what it leaves behind could still replay (S1208 RA review r20, r21):
 * its own record at `key` (`raw`), an older text it superseded there (`prior`), or a record its
 * key names that neither a durable tombstone nor a later payload there names. Storage refused
 * what would settle it. While owed it is pending, a replacement's caller waits, a later
 * replacement of the file queues behind it and takes it over, the keep fails so the close asks,
 * and every flush and commit tries again; the payload is not sent again.
 */
interface Owed {
  key: string;
  raw?: string;
  prior?: string[];
  /** A legacy blob's row the payload came from: it must go too (review r22). */
  row?: Move;
  vault: string;
  job?: BytesHandoff;
}
const owed: Owed[] = [];

/**
 * After a payload landed and its record was acknowledged: is nothing it leaves at `key` able to
 * replay? Its own text (`raw`) and the older ones (`prior`) must be gone, and the records the key
 * names must be gone or named by what the key stores now: a tombstone, or a later payload (which
 * replays rightly). Tries once to make it so, writing a tombstone over its own text if need be;
 * a tombstone with nothing left to name goes.
 */
function retireLanded(key: string, raw: string | undefined, prior: string[] = [], row?: Move): boolean {
  const disk = storage();
  // A legacy blob: its row must be gone, not just asked to go (review r22).
  if (!itemKind(key)) return !row || (!!disk && moveDone(row, disk));
  if (!disk) return false;
  try {
    for (const text of prior) if (disk.getItem(key) === text) disk.removeItem(key);
    if (prior.some((text) => disk.getItem(key) === text)) return false;
  } catch {
    return false;
  }
  const left = settleKey(key);
  let held: string | null = null;
  try { held = disk.getItem(key); } catch { return false; }
  const ours = raw !== undefined && held === raw;
  if (!left.length) {
    if (ours) return dropKey(key);
    if (held !== null && !holdsPayload(held)) dropKey(key);
    return true;
  }
  if (!ours && held !== null && namesAll(key, left)) return true;
  if (!ours && holdsPayload(held)) return false;
  return writeItem(key, { movedFrom: left });
}

/** Record `entry` as owed unless it is settled now. True when settled. */
function settleOrOwe(entry: Owed): boolean {
  if (retireLanded(entry.key, entry.raw, entry.prior, entry.row)) return true;
  owed.push(entry);
  return false;
}

/** Retry the owed retirements; each one done resolves its caller. */
function settleOwed(): void {
  for (const entry of [...owed]) {
    if (!retireLanded(entry.key, entry.raw, entry.prior, entry.row)) continue;
    owed.splice(owed.indexOf(entry), 1);
    entry.job?.resolve?.();
  }
}

function outDone(file: string): void {
  const left = (bytesOut.get(file) ?? 1) - 1;
  if (left > 0) bytesOut.set(file, left);
  else bytesOut.delete(file);
}

/**
 * Paths a bytes write has taken that the file list may not show yet: queued, out (review r18), or
 * a new file landed that `listed` (the file list now) does not show yet (review r19). A new
 * attachment's name skips them, so two drops never pick one path. A landed path the list shows is
 * the list's from then on.
 */
export function reservedPaths(vault: string, listed: Iterable<string> = []): string[] {
  const shown = new Set(listed);
  const out = new Set<string>();
  for (const job of bytesJobs) if (job.vault === vault) out.add(job.path);
  const pathIn = (file: string) => {
    const at = file.indexOf("\0");
    return file.slice(0, at) === vault ? file.slice(at + 1) : null;
  };
  for (const file of bytesOut.keys()) {
    const path = pathIn(file);
    if (path !== null) out.add(path);
  }
  for (const file of [...landedNew]) {
    const path = pathIn(file);
    if (path === null) continue;
    if (shown.has(path)) landedNew.delete(file);
    else out.add(path);
  }
  return [...out];
}

/** A property edit accepted for `source`, replayed with the same payload. */
export function submitProperty(source: string, path: string, edit: unknown): Promise<unknown> {
  if (canSubmit(source, path)) return track(api.setProperty(path, edit as never, false));
  const ord = ++propSeq;
  return new Promise((resolve) => {
    propJobs.push({ vault: source, path, edit, ord, key: ownKey("p", `${source}\0${path}\0${ord}`), resolve });
    persistOwn();
  });
}

/** Read `from` and create `path` only once `source` is the backend again. */
export function queueVaultCopy(source: string, from: string, path: string): Promise<FileEntry> {
  return new Promise((resolve) => {
    copies.push({ vault: source, from, path, key: ownKey("y", `${source}\0${from}\0${path}`), resolve });
    persistOwn();
  });
}

export function runOnVault(work: () => Promise<void>, source = sourceVault()): Promise<void> {
  if (canSubmit(source)) return track(work());
  return new Promise((resolve, reject) => {
    later.push({
      vault: source,
      run: async () => {
        try {
          await work();
          resolve();
        } catch (err) {
          reject(err);
          throw err;
        }
      },
    });
  });
}

export async function flushHandoff(): Promise<boolean> {
  if (propReplay) await propReplay;
  if (writesSealed()) return false;
  const vault = backendRoot();
  settleOwed();
  // A payload whose key still has an older one in flight waits for it to settle, so the older
  // can never land after the newer (S1208 RA review r17). It stays queued; the flush reports
  // that and retries.
  let waiting = false;
  const free = (key: string) => {
    if (!flying.has(key)) return true;
    waiting = true;
    return false;
  };
  // A note's record waits for every replay out at its path, one moved there included (review r30).
  const clear = (note: NoteHandoff) => {
    if (!replaysAt(note.vault, note.path).length) return true;
    waiting = true;
    return false;
  };
  const noteEntries = [...notes.values()].filter((note) => note.vault === vault && !heldBack(note.path) && free(note.key) && clear(note));
  const configEntries = [...configs.values()].filter((config) => config.vault === vault && free(config.key));
  const jobs = structural.filter((job) => job.vault === vault && !heldBack(job.path) && free(job.key));
  // One bytes write per file at a time, after any still out for it (review r18).
  const taking = new Set<string>();
  const files = bytesJobs.filter((job) => {
    if (job.vault !== vault || heldBack(job.path) || !free(job.key)) return false;
    const file = bytesId(job.vault, job.path);
    if (bytesOut.has(file) || taking.has(file)) {
      waiting = true;
      return false;
    }
    taking.add(file);
    return true;
  });
  const props = propJobs.filter((job) => job.vault === vault && !heldBack(job.path) && !job.replaying);
  const copyJobs = copies.filter((job) => job.vault === vault && !heldBack(job.from) && !heldBack(job.path));
  const deferred = later.filter((job) => job.vault === vault);
  for (const note of noteEntries) notes.delete(noteKey(note.vault, note.path));
  for (const config of configEntries) configs.delete(configKey(config.vault, config.name));
  const pull = <T>(list: T[], job: T) => {
    const at = list.indexOf(job);
    if (at >= 0) list.splice(at, 1);
  };
  for (const job of jobs) pull(structural, job);
  for (const job of files) pull(bytesJobs, job);
  for (const job of copyJobs) pull(copies, job);
  for (const job of deferred) pull(later, job);
  // Acknowledge the record this job owns, not whatever its key holds now (S1208 RA review r16).
  // A record a move replaced and still there keeps a tombstone in its place (review r18).
  // What the job owns includes a write of its record not read back, if storage holds it (review r33).
  const ack = (job: { key: string }, edit: (body: StoredHandoff) => StoredHandoff) => retireKey(job.key, ownedNow(job, job.key), edit);
  let failed = false;
  let retryLanes = false;
  const lanesRead = { all: true };
  // The tail stays in propJobs until each edit is sent, so handoffPending still
  // counts it. One tracked promise covers the whole sequence, and each send
  // rechecks the source vault, the seal, and a path hold in that same turn.
  let propDone: Promise<void> | null = null;
  // Each replay taken out of the queues above counts until it settles (S1208 RA review r14).
  // The whole replay, collision check included, is in the quiet chain a vault switch waits on
  // (S1208 RA review r16), not only its first backend call.
  const fly = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    flying.set(key, (flying.get(key) ?? 0) + 1);
    return track(work()).finally(() => {
      const left = (flying.get(key) ?? 1) - 1;
      if (left > 0) flying.set(key, left);
      else flying.delete(key);
    });
  };
  if (props.length) {
    const stopProps = (from: number) => {
      failed = true;
      for (const left of props.slice(from)) left.replaying = false;
    };
    for (const job of props) job.replaying = true;
    const replay = (async () => {
      for (let i = 0; i < props.length; i++) {
        const job = props[i];
        if (!canSubmit(job.vault, job.path)) {
          stopProps(i);
          return;
        }
        try {
          const result = await api.setProperty(job.path, job.edit as never, false);
          ack(job, (body) => ({ ...body, props: (body.props ?? []).filter((row) => !(row.vault === job.vault && row.path === job.path)) }));
          pull(propJobs, job);
          job.resolve?.(result);
        } catch {
          stopProps(i);
          return;
        }
      }
    })();
    propDone = replay.finally(() => {
      if (propReplay === propDone) propReplay = null;
    });
    propReplay = propDone;
  }
  await Promise.all([
    // Each replay counts as out until it has settled and left the flight count, so a writer waiting
    // for it (noteReplaying) can have the next flush send its successor (S1208 RY review r28).
    ...noteEntries.map((saved) => {
      // A legacy blob's row names the path it had before a move its own record couldn't follow.
      const from = legacyFrom.get(saved) ?? saved.path;
      let settled!: () => void;
      // It writes the note where it is now (review r34): `from` only names the row to retire.
      const flight: Flight = { vault: saved.vault, path: saved.path, from, dropped: false, saved, done: new Promise<void>((resolve) => { settled = resolve; }) };
      flights.add(flight);
      return fly(saved.key, async () => {
        if (passed(saved)) {
          // Never sent, so its record is all that is left of it: retired as a landing's is, and owed while
          // storage refuses. A restart can't tell it was passed, and would write it over the newer save
          // (S1208 RY integration review int1).
          if (!dropRecord(saved, from)) failed = true;
          return;
        }
        flight.sending = saved.text;
        try {
          const result = saved.base !== undefined && !saved.expected
            ? await track(replayOverBase(flight, saved.text, saved.base))
            : !saved.expected && UNMERGED.test(saved.path)
              ? await track(replayUnbasedBoard(flight, saved.text))
              : (await track(sendNote(saved.path, saved.text, saved.expected, saved.expected ? saved.vault : undefined, saved.approved)), { written: saved.text });
          if (result === "dropped") {
            // Deleted while it waited: gone with the note, its record retired as the delete began it (dropRecord).
            if (!dropRecord(saved, from)) failed = true;
            return;
          }
          if (!("written" in result)) {
            // Held (a move or delete under way) or sealed after its merge: queued again, merged, at the path as it is now.
            failed = true;
            Object.assign(saved, result, { path: flight.path });
            const at = noteKey(saved.vault, saved.path);
            if (!notes.has(at)) notes.set(at, saved);
            persistOwn();
            return;
          }
          saved.path = flight.path;
          // Heard with the path it landed at: a move while it waited changed it (review r30).
          try { saved.notify?.(result.written, flight.path); } catch { /* the bytes landed */ }
          ack(saved, (body) => ({ ...body, notes: (body.notes ?? []).filter((note) => !(note.vault === saved.vault && (note.path === from || note.path === saved.path) && (note.gen ?? 0) <= saved.gen)) }));
          // Nothing it leaves at its key may replay: an older record it names included (review r21),
          // nor a record it replaced under the same key that storage kept (review r29).
          const row: Move | undefined = itemKind(saved.key) ? undefined : { key: saved.key, note: { vault: saved.vault, path: from, gen: saved.gen } };
          if (!settleOrOwe({ key: saved.key, raw: ownedNow(saved, saved.key), prior: ourTexts(saved, saved.key), vault: saved.vault, row })) failed = true;
        } catch {
          // Deleted meanwhile (its conflict copy failing, say): retired, never queued again (review r30).
          if (flight.dropped) {
            if (!dropRecord(saved, from)) failed = true;
            return;
          }
          failed = true;
          const at = noteKey(saved.vault, flight.path);
          saved.path = flight.path;
          if (!notes.has(at)) notes.set(at, saved);
          // Committed now, as a requeue after a merge is: a move's rewrite still unconfirmed is
          // made from the queue, at the path it is at (S1208 RY review r32).
          persistOwn();
        } finally {
          flight.sending = undefined;
        }
      }).finally(() => {
        flights.delete(flight);
        settled();
      });
    }),
    ...configEntries.map((saved) => fly(saved.key, async () => {
      const id = configKey(saved.vault, saved.name);
      sendingConfig.set(id, saved.text);
      const requeue = () => {
        failed = true;
        if (!configs.has(id)) configs.set(id, saved);
      };
      try {
        await track(api.writeConfig(saved.name, saved.text));
        ack(saved, (body) => ({ ...body, configs: (body.configs ?? []).filter((config) => !(config.vault === saved.vault && config.name === saved.name)) }));
      } catch {
        requeue();
      } finally { sendingConfig.delete(id); }
    })),
    // Each .obsidian file's lane: every window's edits, oldest first, merged onto the file as it
    // is now. A refusal keeps them all in the lane (and its durable records) for the next try;
    // it holds a close or a switch up only if some edit isn't in the durable record.
    ...obsidianFiles(vault, lanesRead).map(async (file) => {
      const result = await commitObsidianLane(vault, file);
      if (result === "queued" || !result.ok) {
        retryLanes = true;
        if (!obsidianDurable(vault, file)) failed = true;
      } else if (lanesApplied(vault, file).length) {
        // Written, but its records haven't all gone (review r35).
        retryLanes = true;
        if (!obsidianDurable(vault, file)) failed = true;
      }
    }),
    ...jobs.map((job) => fly(job.key, async () => {
      const done = (entry: FileEntry) => {
        ack(job, (body) => ({ ...body, structural: (body.structural ?? []).filter((row) => !(row.vault === job.vault && row.path === job.path && row.kind === job.kind)) }));
        // A copy that keeps another record (keepAside) is done once that record can't replay
        // (S1208 SK review r6): until it is gone, or named by a record here, it is owed.
        if (keyMoves.has(job.key) && !settleOrOwe({ key: job.key, raw: ownedNow(job, job.key), prior: ourTexts(job, job.key), vault: job.vault })) failed = true;
        job.resolve?.(entry);
      };
      try {
        const entry = job.kind === "folder"
          ? await track(api.createFolder(job.path))
          : await track(api.createNote(job.path, job.content, job.vault));
        done(entry);
      } catch (err) {
        // The create may have landed with its acknowledgement lost (the page stopped first).
        const landed = await createdBefore(job.kind, job.path, job.content, job.vault, err).catch(() => null);
        if (landed) {
          done(landed);
          return;
        }
        failed = true;
        if (!structural.includes(job)) structural.push(job);
      }
    })),
    ...files.map((job) => fly(job.key, async () => {
      const file = bytesId(job.vault, job.path);
      bytesOut.set(file, (bytesOut.get(file) ?? 0) + 1);
      const done = () => {
        if (job.op === "write") landedNew.add(file);
        ack(job, (body) => ({ ...body, bytes: (body.bytes ?? []).filter((row) => !(row.vault === job.vault && row.path === job.path && row.op === job.op)) }));
        // Done only once neither it nor what it superseded can replay (review r20, r21); else owed.
        const row: Move | undefined = itemKind(job.key) ? undefined : { key: job.key, bytes: { vault: job.vault, path: job.path, op: job.op, b64: job.b64 } };
        const entry: Owed = { key: job.key, raw: ownedNow(job, job.key), prior: ourTexts(job, job.key), vault: job.vault, job, row };
        if (!settleOrOwe(entry)) {
          failed = true;
          // A replacement of the file queued while this one was out takes its retirement over
          // (review r22), as one submitted after it became owed does: its record names what
          // this one left, and neither is done before nothing can replay.
          const newer = job.op === "replace" ? bytesJobs.find((other) => other !== job && other.op === "replace" && other.vault === job.vault && other.path === job.path) : undefined;
          if (newer) {
            owed.splice(owed.indexOf(entry), 1);
            supersede(job, newer);
            persistOwn();
          }
          return;
        }
        job.resolve?.();
      };
      // Decoded inside the failure path: a malformed restored record stays queued (review r16).
      let raw: Uint8Array | null = null;
      try {
        raw = decodeBytes(job.b64);
        if (job.op === "replace") await track(api.replaceFileBytes(job.path, raw));
        else await track(api.writeFileBytes(job.path, raw));
        done();
      } catch (err) {
        // A new file's bytes already there, the same ones: an earlier write landed unacknowledged.
        if (raw && job.op === "write" && isExisting(err) && (await sameBytes(job.path, raw, job.vault).catch(() => false))) {
          done();
          return;
        }
        failed = true;
        // A newer replacement accepted while this one was out supersedes it: the older one is not
        // put back behind it, in the queue or in storage (review r17, r18). A new file's write
        // always goes back: nothing supersedes it.
        const newer = job.op === "replace" ? bytesJobs.find((other) => other !== job && other.op === "replace" && other.vault === job.vault && other.path === job.path) : undefined;
        if (newer) {
          // Durably, as at accept (review r19): its record goes once the newer one is stored.
          supersede(job, newer);
          persistOwn();
        } else if (!bytesJobs.includes(job)) bytesJobs.push(job);
      } finally {
        outDone(file);
      }
    })),
    ...(propDone ? [track(propDone)] : []),
    ...copyJobs.map((job) => fly(job.key, async () => {
      try {
        if (backendRoot() !== job.vault || writesSealed()) {
          failed = true;
          if (!copies.includes(job)) copies.push(job);
          return;
        }
        const content = await api.readNote(job.from);
        if (backendRoot() !== job.vault || writesSealed()) {
          failed = true;
          if (!copies.includes(job)) copies.push(job);
          return;
        }
        let entry: FileEntry;
        try {
          entry = await api.createNote(job.path, content, job.vault);
        } catch (err) {
          const landed = await createdBefore("note", job.path, content, job.vault, err).catch(() => null);
          if (!landed) throw err;
          entry = landed;
        }
        ack(job, (body) => body);
        job.resolve?.(entry);
      } catch {
        failed = true;
        if (!copies.includes(job)) copies.push(job);
      }
    })),
    ...deferred.map((job) => fly("", async () => {
      try {
        await job.run();
      } catch {
        failed = true;
        if (!later.includes(job)) later.push(job);
      }
    })),
  ]);
  if (owed.some((entry) => entry.vault === vault)) failed = true;
  if (failed || retryLanes || waiting || !lanesRead.all) scheduleRetry();
  else if (!handoffPending(vault)) clearRetry();
  return !failed && !waiting;
}

function isExisting(err: unknown): boolean {
  return /^already exists/i.test(err instanceof Error ? err.message : String(err));
}

/**
 * A read for `vault`'s collision check (S1208 RA review r16): only while this page still writes
 * to it, checked before and after the call. A vault switch seals every window before the
 * backend moves, so a read that ends with no seal and the same root was answered by `vault`.
 */
async function readOn<T>(vault: string, read: () => Promise<T>): Promise<T> {
  if (writesSealed() || backendRoot() !== vault) throw new Error("the vault changed");
  const value = await read();
  if (writesSealed() || backendRoot() !== vault) throw new Error("the vault changed");
  return value;
}

async function sameBytes(path: string, raw: Uint8Array, vault: string): Promise<boolean> {
  const there = new Uint8Array(await readOn(vault, () => api.readFileBytes(path)));
  return there.length === raw.length && there.every((byte, i) => byte === raw[i]);
}

/** A numbered conflicted copy beside `path`, created only in `vault`, never over a file. */
async function collisionCopy(path: string, text: string, vault: string): Promise<FileEntry> {
  const slash = path.lastIndexOf("/"), dot = path.lastIndexOf(".");
  const stem = conflictCopyStem(path, new Date()), ext = dot > slash ? path.slice(dot) : "";
  for (let n = 1; ; n++) {
    const copy = `${stem}${n > 1 ? ` ${n}` : ""}${ext}`;
    try {
      return await api.createNote(copy, text, vault);
    } catch (err) {
      if (n >= 50 || !isExisting(err)) throw err;
    }
  }
}

/**
 * A replayed create refused because `path` already exists (S1208 RA review r15, r16): the earlier
 * create can have landed after the page that sent it stopped, so its record was never
 * acknowledged. The existing file is never overwritten and the payload is never dropped only
 * because the name is taken. Everything is read from and written to `vault` only.
 * - The entry is the one the vault lists at `path`, with its real type; none there: queued.
 * - A folder create is done only by a folder there; a file there keeps the job queued.
 * - A note create is done by a regular file holding its text, or by any regular file when the
 *   payload is empty (nothing to keep). Other text there (or a folder): the payload goes into a
 *   numbered conflicted copy, created in `vault` only.
 * Null for any other refusal, or when the vault changed meanwhile: the job stays queued.
 */
async function createdBefore(kind: string, path: string, content: string, vault: string, err: unknown): Promise<FileEntry | null> {
  if (!isExisting(err)) return null;
  const there = (await readOn(vault, () => api.listFiles())).find((entry) => entry.path === path);
  if (!there) return null;
  if (kind === "folder") return there.is_dir ? there : null;
  if (!there.is_dir) {
    if (content === "") return there;
    const disk = await readOn(vault, () => api.noteVersion(vault, path));
    if (disk?.text != null && editorForm(disk.text) === editorForm(content)) return there;
  }
  if (writesSealed() || backendRoot() !== vault) return null;
  return collisionCopy(path, content, vault);
}

export function replayHandoff(): Promise<boolean> {
  return flushHandoff();
}

export function restoreDurableHandoff(): void {
  notes.clear();
  configs.clear();
  structural.splice(0);
  bytesJobs.splice(0);
  propJobs.splice(0);
  copies.splice(0);
  later.splice(0);
  flights.clear();
  sendingConfig.clear();
  lanes.clear();
  keyMoves.clear();
  restage.clear();
  owed.splice(0);
  loadStored();
}

export function resetHandoffForTests(): void {
  inMemory = null;
  notes.clear();
  configs.clear();
  structural.splice(0);
  bytesJobs.splice(0);
  propJobs.splice(0);
  copies.splice(0);
  later.splice(0);
  lanes.clear();
  obsLastAt = 0;
  propReplay = null;
  flying.clear();
  keyMoves.clear();
  restage.clear();
  bytesOut.clear();
  landedNew.clear();
  owed.splice(0);
  quiet = Promise.resolve();
  flights.clear();
  sendingConfig.clear();
  captureDirty = () => [];
  conflictCopier = plainCopier;
  captureConfig = () => [];
  clearRetry();
  const disk = storage();
  forgetStorageForTests();
  if (!disk) return;
  for (const key of storedKeys(disk)) {
    try { disk.removeItem(key); } catch { /* already gone */ }
  }
  knownKeys.clear();
  knownKeys.add(STORE);
}
