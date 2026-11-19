// Snapshot rules shared with the Rust store: one new snapshot per note per
// interval, then drop by age and by a total size cap. Lists here are
// oldest-first. The modal asks for newest-first when it draws them.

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

export interface RecoveryPolicy {
  enabled: boolean;
  intervalMs: number;
  retentionMs: number;
  maxTotalBytes: number;
  maxNoteBytes: number;
}

export const DEFAULT_POLICY: RecoveryPolicy = {
  enabled: true,
  intervalMs: DEFAULT_INTERVAL_MS,
  retentionMs: DEFAULT_RETENTION_MS,
  maxTotalBytes: DEFAULT_MAX_TOTAL_BYTES,
  maxNoteBytes: DEFAULT_MAX_NOTE_BYTES,
};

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

/** Drop snapshots older than the retention, then the oldest until the size cap holds. */
export function prune(snaps: RecoverySnap[], now: number, policy: RecoveryPolicy): RecoverySnap[] {
  const cutoff = now - policy.retentionMs;
  const kept = snaps.filter((snap) => snap.id >= cutoff).sort((a, b) => a.id - b.id);
  let total = kept.reduce((sum, snap) => sum + snap.size, 0);
  let drop = 0;
  while (total > policy.maxTotalBytes && drop < kept.length) {
    total -= kept[drop].size;
    drop++;
  }
  return kept.slice(drop);
}

/**
 * Record the text a successful save replaced (`previous`, or `next` when the
 * file was just created). A save inside the interval, or one whose text
 * matches the newest snapshot, writes nothing. A disabled policy leaves the
 * list alone, including snapshots that are past the retention.
 */
export function applySave(snaps: RecoverySnap[], previous: string | null, next: string, now: number, policy: RecoveryPolicy): RecoverySnap[] {
  if (!policy.enabled) return snaps;
  const basis = previous ?? next;
  let kept = prune(snaps, now, policy);
  if (utf8Length(basis) > policy.maxNoteBytes) return kept;
  const newest = kept[kept.length - 1];
  if (newest && (now - newest.id < policy.intervalMs || newest.text === basis)) return kept;
  let id = now;
  while (kept.some((snap) => snap.id === id)) id += 1;
  kept = [...kept, { id, text: basis, size: utf8Length(basis) }];
  return prune(kept, now, policy);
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
  locales?: Intl.LocalesArgument;
  timeZone?: string;
}): RecoveryView {
  const paths = opts.files.map((file) => file.path).sort(compareNames);
  const selected = opts.selected && paths.includes(opts.selected) ? opts.selected : pickFile(paths, opts.active);
  const file = opts.files.find((item) => item.path === selected);
  const snaps = [...(file?.snapshots ?? [])].sort((a, b) => b.id - a.id);
  const selectedId = snaps.some((snap) => snap.id === opts.selectedId) ? opts.selectedId! : (snaps[0]?.id ?? null);
  const diff = selectedId === null || opts.snapshotText === null ? null : lineDiff(opts.snapshotText, opts.currentText);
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
    tooBig: selected && opts.snapshotText !== null && diff === null ? DIFF_TOO_BIG : null,
    empty: selected ? null : RECOVERY_EMPTY,
  };
}
