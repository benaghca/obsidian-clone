// Snapshot rules shared with the Rust store. The first save of an existing
// note keeps the text it replaced, and that copy does not start the interval.
// Later saves keep the newest text and write it when the interval is due.
// Lists here are oldest-first. The modal asks for newest-first when it draws them.

import { compareNames } from "../paths";
import { DIFF_TOO_BIG, lineDiff, type DiffLine } from "./diff";

export interface RecoverySnap {
  id: number;
  text: string;
  /** UTF-8 size, the same number the file's length would be. */
  size: number;
}

export const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
export const DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const DEFAULT_MAX_NOTE_BYTES = 1024 * 1024;
/** Counted for every snapshot, so an empty file is not free. */
export const DEFAULT_ENTRY_OVERHEAD = 4096;
export const DEFAULT_MAX_ENTRIES = 2048;

export interface RecoveryPolicy {
  enabled: boolean;
  intervalMs: number;
  retentionMs: number;
  maxTotalBytes: number;
  maxNoteBytes: number;
  entryOverhead: number;
  maxEntries: number;
}

export const DEFAULT_POLICY: RecoveryPolicy = {
  enabled: true,
  intervalMs: DEFAULT_INTERVAL_MS,
  retentionMs: DEFAULT_RETENTION_MS,
  maxTotalBytes: DEFAULT_MAX_TOTAL_BYTES,
  maxNoteBytes: DEFAULT_MAX_NOTE_BYTES,
  entryOverhead: DEFAULT_ENTRY_OVERHEAD,
  maxEntries: DEFAULT_MAX_ENTRIES,
};

/** Snapshots plus the text still waiting for its interval. */
export interface NoteHistory {
  snaps: RecoverySnap[];
  /** When the last periodic capture was written. The pre-change copy does not set this. */
  clock: number | null;
  pending: { text: string; due: number } | null;
}

export function emptyHistory(): NoteHistory {
  return { snaps: [], clock: null, pending: null };
}

/** Markdown notes only, and not inside a hidden folder. Same rule as Rust `eligible`. */
export function eligibleNote(rel: string): boolean {
  if (rel.length > 1024 || rel.startsWith("/") || rel.includes("\\") || rel.includes("\0")) return false;
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  if (base.length <= 3 || base.slice(-3).toLowerCase() !== ".md") return false;
  return rel.split("/").every((part) => part.length > 0 && part !== "." && part !== ".." && !part.startsWith("."));
}

export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

function accounted(size: number, policy: RecoveryPolicy): number {
  return size + policy.entryOverhead;
}

/** Drop snapshots older than the retention, then the oldest until the size and entry caps hold. */
export function prune(snaps: RecoverySnap[], now: number, policy: RecoveryPolicy): RecoverySnap[] {
  const cutoff = now - policy.retentionMs;
  const kept = snaps.filter((snap) => snap.id >= cutoff).sort((a, b) => a.id - b.id);
  let total = kept.reduce((sum, snap) => sum + accounted(snap.size, policy), 0);
  let drop = 0;
  while (drop < kept.length && (total > policy.maxTotalBytes || kept.length - drop > policy.maxEntries)) {
    total -= accounted(kept[drop].size, policy);
    drop++;
  }
  return kept.slice(drop);
}

function pushSnap(snaps: RecoverySnap[], now: number, text: string): RecoverySnap[] {
  let id = now;
  while (snaps.some((snap) => snap.id === id)) id += 1;
  return [...snaps, { id, text, size: utf8Length(text) }];
}

function newest(snaps: RecoverySnap[]): RecoverySnap | undefined {
  return snaps.reduce<RecoverySnap | undefined>((best, snap) => (!best || snap.id > best.id ? snap : best), undefined);
}

/**
 * Record `next` when its interval is due. The first save of an existing note
 * also keeps `previous`, and that copy does not start the interval. A later
 * save inside the interval replaces the pending text. A disabled policy leaves
 * the history alone, including snapshots past the retention.
 */
export function applySave(state: NoteHistory, previous: string | null, next: string, now: number, policy: RecoveryPolicy): NoteHistory {
  if (!policy.enabled) return state;
  let snaps = state.snaps;
  if (previous !== null && previous !== next && snaps.length === 0 && utf8Length(previous) <= policy.maxNoteBytes) {
    snaps = pushSnap(snaps, now, previous);
  }
  if (utf8Length(next) > policy.maxNoteBytes) {
    return { snaps: prune(snaps, now, policy), clock: state.clock, pending: state.pending };
  }
  if (newest(snaps)?.text === next) {
    return { snaps: prune(snaps, now, policy), clock: state.clock, pending: null };
  }
  const due = state.clock === null || now - state.clock >= policy.intervalMs;
  if (due) {
    snaps = pushSnap(snaps, now, next);
    return { snaps: prune(snaps, now, policy), clock: now, pending: null };
  }
  return {
    snaps: prune(snaps, now, policy),
    clock: state.clock,
    pending: { text: next, due: (state.clock ?? now) + policy.intervalMs },
  };
}

/** Write a pending capture whose interval has elapsed, then prune. Recording off still prunes. */
export function captureDue(state: NoteHistory, now: number, policy: RecoveryPolicy): NoteHistory {
  let next = state;
  if (policy.enabled && state.pending && now >= state.pending.due && utf8Length(state.pending.text) <= policy.maxNoteBytes) {
    if (newest(state.snaps)?.text !== state.pending.text) {
      next = { snaps: pushSnap(state.snaps, now, state.pending.text), clock: now, pending: null };
    } else {
      next = { ...state, pending: null };
    }
  }
  return { ...next, snaps: prune(next.snaps, now, policy) };
}

/** Keep `text` immediately. A restore uses this so unsaved text is durable before it is replaced. */
export function forceSnapshot(state: NoteHistory, text: string, now: number, policy: RecoveryPolicy): NoteHistory {
  if (utf8Length(text) > policy.maxNoteBytes) throw new Error("snapshot is too large");
  if (newest(state.snaps)?.text === text) return { ...state, snaps: prune(state.snaps, now, policy) };
  return {
    snaps: prune(pushSnap(state.snaps, now, text), now, policy),
    clock: now,
    pending: state.pending?.text === text ? null : state.pending,
  };
}

/**
 * Follow a rename of a note or a folder. A snapshot id that already exists
 * at the destination stays; the source's copy of that id is dropped.
 */
export function renameSnapshots(files: Map<string, RecoverySnap[]>, from: string, to: string): void {
  if (!from || from === to) return;
  const paths = [...files.keys()];
  for (const path of paths) {
    if (path !== from && !path.startsWith(`${from}/`)) continue;
    const next = to + path.slice(from.length);
    const src = files.get(path);
    if (!src) continue;
    files.delete(path);
    const dest = files.get(next);
    if (!dest) {
      files.set(next, src);
      continue;
    }
    const ids = new Set(dest.map((snap) => snap.id));
    for (const snap of src) if (!ids.has(snap.id)) dest.push(snap);
    dest.sort((a, b) => a.id - b.id);
  }
}

export function newestFirst(snaps: RecoverySnap[]): RecoverySnap[] {
  return [...snaps].sort((a, b) => b.id - a.id);
}

export const RECOVERY_TITLE = "File recovery";
export const RECOVERY_COPY = "Copy";
export const RECOVERY_RESTORE = "Restore";
export const RECOVERY_EMPTY = "No snapshots found.";
export const RECOVERY_LOADING = "Loading snapshots…";
export const RECOVERY_COMPARING = "Comparing this snapshot with the current note.";

export interface ListedSnap {
  id: number;
  size: number;
}

export interface ListedFile {
  path: string;
  snapshots: ListedSnap[];
}

export interface RecoveryChoice {
  path: string;
  label: string;
}

export interface RecoveryStamp {
  id: number;
  label: string;
}

/** What the File recovery modal shows for one choice of file and snapshot. */
export interface RecoveryView {
  title: string;
  copyLabel: string;
  restoreLabel: string;
  files: RecoveryChoice[];
  selected: string | null;
  snapshots: RecoveryStamp[];
  selectedId: number | null;
  header: string;
  diff: DiffLine[] | null;
  tooBig: string | null;
  empty: string | null;
}

export function fileLabel(path: string, exists: boolean): string {
  return exists ? path : `${path} (deleted)`;
}

/** Locale-stable when `locales` and `timeZone` are passed. The modal uses the local clock. */
export function formatSnapshotTime(id: number, locales?: Intl.LocalesArgument, timeZone?: string): string {
  return new Date(id).toLocaleString(locales, { dateStyle: "medium", timeStyle: "short", timeZone });
}

/** Active note when it has snapshots, otherwise the first file in name order. */
export function pickFile(paths: string[], active: string | null): string | null {
  if (active && paths.includes(active)) return active;
  return paths[0] ?? null;
}

export function recoveryView(opts: {
  files: ListedFile[];
  active: string | null;
  exists(path: string): boolean;
  snapshotText: string | null;
  currentText: string;
  selected?: string | null;
  selectedId?: number | null;
  /** Set when the comparison was already run (possibly off the UI thread). */
  diffLines?: DiffLine[] | null;
  diffPending?: boolean;
  tooBig?: boolean;
  locales?: Intl.LocalesArgument;
  timeZone?: string;
}): RecoveryView {
  const paths = opts.files.map((file) => file.path).sort(compareNames);
  const selected = opts.selected && paths.includes(opts.selected) ? opts.selected : pickFile(paths, opts.active);
  const file = opts.files.find((item) => item.path === selected);
  const snaps = [...(file?.snapshots ?? [])].sort((a, b) => b.id - a.id);
  const selectedId = snaps.some((snap) => snap.id === opts.selectedId) ? opts.selectedId! : (snaps[0]?.id ?? null);
  const diff =
    opts.tooBig || opts.diffPending || selectedId === null || opts.snapshotText === null
      ? null
      : opts.diffLines !== undefined
        ? opts.diffLines
        : lineDiff(opts.snapshotText, opts.currentText);
  return {
    title: RECOVERY_TITLE,
    copyLabel: RECOVERY_COPY,
    restoreLabel: RECOVERY_RESTORE,
    files: paths.map((path) => ({ path, label: fileLabel(path, opts.exists(path)) })),
    selected,
    snapshots: snaps.map((snap) => ({ id: snap.id, label: formatSnapshotTime(snap.id, opts.locales, opts.timeZone) })),
    selectedId,
    header: selected ? RECOVERY_COMPARING : RECOVERY_EMPTY,
    diff,
    tooBig: opts.tooBig || (selected && opts.snapshotText !== null && diff === null && !opts.diffPending) ? DIFF_TOO_BIG : null,
    empty: selected ? null : RECOVERY_EMPTY,
  };
}
