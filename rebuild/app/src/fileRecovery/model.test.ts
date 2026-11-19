import { expect, test } from "vitest";
import { defaults, FILES, sanitize, serialize } from "../settings/schema";
import { applySave, DEFAULT_POLICY, eligibleNote, prune, renameSnapshots, type RecoveryPolicy, type RecoverySnap, utf8Length } from "./model";

const day = 24 * 60 * 60 * 1000;

function policy(over: Partial<RecoveryPolicy> = {}): RecoveryPolicy {
  return { ...DEFAULT_POLICY, retentionMs: 365 * day, ...over };
}

test("interval keeps one snapshot until the interval elapses, and an equal text does not add another", () => {
  const intervalMs = 60_000;
  let snaps = applySave([], "old", "one", 0, policy({ intervalMs }));
  snaps = applySave(snaps, "one", "two", intervalMs - 1, policy({ intervalMs }));
  expect(snaps.map((snap) => snap.text)).toEqual(["old"]);
  snaps = applySave(snaps, "two", "three", intervalMs, policy({ intervalMs }));
  expect(snaps.map((snap) => snap.text)).toEqual(["old", "two"]);
  snaps = applySave(snaps, "two", "again", intervalMs * 2, policy({ intervalMs }));
  expect(snaps.map((snap) => snap.text)).toEqual(["old", "two"]);
});

test("age drops snapshots older than the retention and keeps one whose id equals the cutoff", () => {
  const now = 30 * day;
  const retentionMs = 7 * day;
  let snaps = applySave([], "old", "x", now - 8 * day, policy({ intervalMs: 0, retentionMs }));
  snaps = applySave(snaps, "mid", "x", now - day, policy({ intervalMs: 0, retentionMs }));
  expect(snaps.map((snap) => snap.text)).toEqual(["old", "mid"]);
  snaps = applySave(snaps, "new", "x", now, policy({ intervalMs: 0, retentionMs }));
  expect(snaps.map((snap) => snap.text)).toEqual(["mid", "new"]);
});

test("size cap drops the oldest snapshots", () => {
  const capped = policy({ intervalMs: 0, maxTotalBytes: 25, maxNoteBytes: 100 });
  let snaps: RecoverySnap[] = [];
  for (const [i, ch] of ["a", "b", "c", "d"].entries()) snaps = applySave(snaps, ch.repeat(10), "next", i + 1, capped);
  expect(snaps.map((snap) => snap.text)).toEqual(["c".repeat(10), "d".repeat(10)]);
  expect(snaps.reduce((sum, snap) => sum + snap.size, 0)).toBeLessThanOrEqual(25);
});

test("a note over the per-note cap is skipped, and a disabled policy does not record or prune", () => {
  expect(applySave([], "hello", "x", 1, policy({ maxNoteBytes: 4 }))).toEqual([]);
  const kept = applySave([], "keep", "x", 1, policy({ intervalMs: 0 }));
  const later = applySave(kept, "next", "x", kept[0].id + 8 * day, policy({ enabled: false, retentionMs: day }));
  expect(later).toBe(kept);
});

test("rename moves a note and a folder and does not overwrite a snapshot id", () => {
  const files = new Map<string, RecoverySnap[]>([
    ["A.md", [{ id: 1, text: "from-a", size: 6 }]],
    ["Sub/C.md", [{ id: 2, text: "from-c", size: 6 }]],
    ["Right.md", [{ id: 4, text: "right", size: 5 }]],
    ["Left.md", [{ id: 4, text: "clash", size: 5 }, { id: 3, text: "left", size: 4 }]],
  ]);
  renameSnapshots(files, "A.md", "Sub/B.md");
  renameSnapshots(files, "Sub", "Other");
  expect(files.get("Other/B.md")?.map((snap) => snap.text)).toEqual(["from-a"]);
  expect(files.get("Other/C.md")?.map((snap) => snap.text)).toEqual(["from-c"]);
  expect(files.has("Sub/C.md")).toBe(false);
  renameSnapshots(files, "Left.md", "Right.md");
  expect(files.get("Right.md")?.map((snap) => snap.text)).toEqual(["left", "right"]);
  expect(files.has("Left.md")).toBe(false);
});

test("hidden paths, attachments and escapes are not notes", () => {
  expect(eligibleNote("A.md")).toBe(true);
  expect(eligibleNote("Sub/A.MD")).toBe(true);
  expect(eligibleNote(".trash/A.md")).toBe(false);
  expect(eligibleNote("pic.png")).toBe(false);
  expect(eligibleNote("../A.md")).toBe(false);
  expect(eligibleNote(".md")).toBe(false);
});

test("snapshot size counts UTF-8 bytes", () => {
  expect(utf8Length("é")).toBe(2);
  const snaps = applySave([], "é", "x", 1, policy({ intervalMs: 0, maxNoteBytes: 1 }));
  expect(snaps).toEqual([]);
  const kept = applySave([], "é", "x", 1, policy({ intervalMs: 0 }));
  expect(kept[0].size).toBe(2);
  expect(prune(kept, 1, policy({ maxTotalBytes: 1 })).map((snap) => snap.text)).toEqual([]);
});

test("file recovery settings use the same ranges as the store and omit defaults", () => {
  const spec = FILES["file-recovery.json"];
  expect(serialize(spec, defaults(spec))).toBe("{}\n");
  expect(sanitize(spec, { interval: 12, retention: 9 }).values).toEqual({ interval: 12, retention: 9 });
  expect(sanitize(spec, { interval: 0, retention: 9999 }).values).toEqual({ interval: 5, retention: 7 });
  expect(defaults(FILES["core-plugins.json"])["file-recovery"]).toBe(true);
});
