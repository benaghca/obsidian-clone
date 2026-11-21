import { expect, test } from "vitest";
import { defaults, FILES, sanitize, serialize } from "../settings/schema";
import { applySave, captureDue, DEFAULT_ENTRY_OVERHEAD, DEFAULT_POLICY, eligibleNote, emptyHistory, prune, renameSnapshots, type NoteHistory, type RecoveryPolicy, type RecoverySnap, utf8Length } from "./model";

const day = 24 * 60 * 60 * 1000;

function policy(over: Partial<RecoveryPolicy> = {}): RecoveryPolicy {
  return { ...DEFAULT_POLICY, retentionMs: 365 * day, ...over };
}

function texts(state: NoteHistory): string[] {
  return [...state.snaps].sort((a, b) => b.id - a.id).map((snap) => snap.text);
}

test("the saved text is captured when due, and the pre-change copy does not use up the interval", () => {
  const intervalMs = 60_000;
  const rules = policy({ intervalMs });
  let state = applySave(emptyHistory(), "A", "B", 0, rules);
  expect(texts(state)).toEqual(["B", "A"]);
  state = applySave(state, "B", "C", 1_000, rules);
  state = applySave(state, "C", "D", 2_000, rules);
  expect(texts(state)).toEqual(["B", "A"]);
  expect(state.pending?.text).toBe("D");
  state = captureDue(state, intervalMs, rules);
  expect(texts(state)).toEqual(["D", "B", "A"]);
  state = applySave(state, "D", "D", intervalMs * 3, rules);
  expect(texts(state).filter((text) => text === "D")).toEqual(["D"]);
});

test("age drops snapshots older than the retention and keeps one whose id equals the cutoff", () => {
  const now = 30 * day;
  const retentionMs = 7 * day;
  const rules = policy({ intervalMs: 0, retentionMs });
  let state = applySave(emptyHistory(), "old", "old", now - 8 * day, rules);
  state = applySave(state, "mid", "mid", now - day, rules);
  state = applySave(state, "new", "new", now, rules);
  expect(texts(state)).toEqual(["new", "mid"]);
  const kept = prune([{ id: now - retentionMs, text: "edge", size: 4 }], now, rules);
  expect(kept.map((snap) => snap.text)).toEqual(["edge"]);
});

test("size cap drops the oldest snapshots, and empty ones are not free", () => {
  const capped = policy({ intervalMs: 0, maxTotalBytes: 25, maxNoteBytes: 100, entryOverhead: 0 });
  let state = emptyHistory();
  for (const [i, ch] of ["a", "b", "c", "d"].entries()) {
    const text = ch.repeat(10);
    state = applySave(state, text, text, i + 1, capped);
  }
  expect(texts(state)).toEqual(["d".repeat(10), "c".repeat(10)]);
  expect(state.snaps.reduce((sum, snap) => sum + snap.size, 0)).toBeLessThanOrEqual(25);
  const empty = policy({ intervalMs: 0, maxTotalBytes: DEFAULT_ENTRY_OVERHEAD + 1, entryOverhead: DEFAULT_ENTRY_OVERHEAD, maxEntries: 8 });
  let blanks = applySave(emptyHistory(), null, "a", 20, empty);
  blanks = applySave(blanks, "a", "b", 21, empty);
  expect(texts(blanks)).toEqual(["b"]);
});

test("a note over the per-note cap is skipped, and a disabled policy does not record or prune", () => {
  expect(applySave(emptyHistory(), "hello", "hello", 1, policy({ maxNoteBytes: 4 })).snaps).toEqual([]);
  const kept = applySave(emptyHistory(), "keep", "keep", 1, policy({ intervalMs: 0 }));
  const later = applySave(kept, "next", "x", kept.snaps[0].id + 8 * day, policy({ enabled: false, retentionMs: day }));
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
  const snaps = applySave(emptyHistory(), "é", "é", 1, policy({ intervalMs: 0, maxNoteBytes: 1 }));
  expect(snaps.snaps).toEqual([]);
  const kept = applySave(emptyHistory(), "é", "é", 1, policy({ intervalMs: 0 }));
  expect(kept.snaps[0].size).toBe(2);
  expect(prune(kept.snaps, 1, policy({ maxTotalBytes: 1, entryOverhead: 0 })).map((snap) => snap.text)).toEqual([]);
});

test("file recovery settings use the same ranges as the store and omit defaults", () => {
  const spec = FILES["file-recovery.json"];
  expect(serialize(spec, defaults(spec))).toBe("{}\n");
  expect(sanitize(spec, { interval: 12, retention: 9 }).values).toEqual({ interval: 12, retention: 9 });
  expect(sanitize(spec, { interval: 0, retention: 9999 }).values).toEqual({ interval: 5, retention: 7 });
  expect(defaults(FILES["core-plugins.json"])["file-recovery"]).toBe(true);
});
