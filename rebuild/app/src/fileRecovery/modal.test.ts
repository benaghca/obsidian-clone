import { expect, test } from "vitest";
import { lineDiff, traceBytes, MAX_TRACE_BYTES } from "./diff";
import { RECOVERY_COPY, RECOVERY_RESTORE, RECOVERY_TITLE, fileLabel, formatSnapshotTime, recoveryView } from "./model";

const files = [
  { path: "Zed.md", snapshots: [{ id: 2_000, size: 3 }] },
  { path: "A.md", snapshots: [{ id: 3_000, size: 4 }, { id: 1_000, size: 3 }] },
];

test("the modal lists files by name, preselects the active note, and shows newest snapshots first", () => {
  const view = recoveryView({
    files,
    active: "A.md",
    exists: (path) => path !== "Zed.md",
    snapshotText: "snap",
    currentText: "now",
    locales: "en-US",
    timeZone: "UTC",
  });
  expect(view.title).toBe(RECOVERY_TITLE);
  expect(view.copyLabel).toBe(RECOVERY_COPY);
  expect(view.restoreLabel).toBe(RECOVERY_RESTORE);
  expect(view.files.map((file) => file.path)).toEqual(["A.md", "Zed.md"]);
  expect(view.selected).toBe("A.md");
  expect(view.files.find((file) => file.path === "Zed.md")?.label).toBe(fileLabel("Zed.md", false));
  expect(view.snapshots.map((snap) => snap.id)).toEqual([3_000, 1_000]);
  expect(view.selectedId).toBe(3_000);
  expect(view.header).toBe("Comparing this snapshot with the current note.");
  expect(view.diff).toEqual([
    { kind: "del", text: "snap" },
    { kind: "add", text: "now" },
  ]);
  expect(view.snapshots[0].label).toBe(formatSnapshotTime(3_000, "en-US", "UTC"));
});

test("a snapshot that matches the current note has no additions or deletions", () => {
  const view = recoveryView({
    files: [{ path: "A.md", snapshots: [{ id: 1, size: 1 }] }],
    active: null,
    exists: () => true,
    snapshotText: "same\nline",
    currentText: "same\nline",
  });
  expect(view.diff?.every((line) => line.kind === "same")).toBe(true);
  expect(lineDiff("only snapshot", "only snapshot\nextra")).toEqual([
    { kind: "same", text: "only snapshot" },
    { kind: "add", text: "extra" },
  ]);
});

test("a note that is too large to compare still names copy and restore", () => {
  const huge = "x".repeat(200_000);
  const view = recoveryView({
    files: [{ path: "A.md", snapshots: [{ id: 1, size: huge.length }] }],
    active: "A.md",
    exists: () => true,
    snapshotText: huge,
    currentText: "y",
  });
  expect(view.diff).toBeNull();
  expect(view.tooBig).toMatch(/copy or restore/i);
  expect(view.copyLabel).toBe("Copy");
  expect(view.restoreLabel).toBe("Restore");
});

test("two long disjoint notes are not diffed on the caller", () => {
  const snapshot = Array.from({ length: 4000 }, (_, i) => `s${i}`).join("\n");
  const current = Array.from({ length: 4000 }, (_, i) => `c${i}`).join("\n");
  expect(traceBytes(4000, 4000)).toBeGreaterThan(MAX_TRACE_BYTES);
  expect(lineDiff(snapshot, current)).toBeNull();
});

test("with no snapshots the modal says so and does not invent a file", () => {
  const view = recoveryView({
    files: [],
    active: "A.md",
    exists: () => true,
    snapshotText: null,
    currentText: "",
  });
  expect(view.selected).toBeNull();
  expect(view.empty).toBe("No snapshots found.");
  expect(view.diff).toBeNull();
  expect(view.tooBig).toBeNull();
});
