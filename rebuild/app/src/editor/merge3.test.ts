import { Text } from "@codemirror/state";
import { expect, test } from "vitest";
import { conflictCopyStem, merge3, mergeLate, mergeTyped } from "./merge3";

/** The local text with the merge applied, and how many hunks conflicted. */
function run(base: string, local: string, remote: string) {
  const { changes, conflicts } = merge3(base, local, remote);
  return { text: changes.apply(Text.of(local.split("\n"))).toString(), conflicts };
}

test("edits to different lines are both kept", () => {
  expect(run("a\nb\nc", "a typed\nb\nc", "a\nb\nc synced")).toEqual({ text: "a typed\nb\nc synced", conflicts: 0 });
  // A line inserted by the other side, next to the line being typed on.
  expect(run("# Plan\n- one\n\n## Notes\n", "# Plan\n- one\n\n## Notes\nTyping", "# Plan\n- one\n- from phone\n\n## Notes\n"))
    .toEqual({ text: "# Plan\n- one\n- from phone\n\n## Notes\nTyping", conflicts: 0 });
});

test("the same line changed differently on both sides is a conflict and keeps the local line whole", () => {
  // Never "Meet at 91" or "Meet at 19": a value neither side wrote.
  expect(run("Meet at 10", "Meet at 11", "Meet at 9")).toEqual({ text: "Meet at 11", conflicts: 1 });
  expect(run("Meet at 10\nend", "Meet at 110\nend", "Meet at 100\nend")).toEqual({ text: "Meet at 110\nend", conflicts: 1 });
});

test("front matter: one property each side merges, the same property both sides conflicts", () => {
  const base = "---\nstatus: doing\nrating: 5\n---\nBody\n";
  expect(run(base, base.replace("doing", "done"), base.replace("5", "4")))
    .toEqual({ text: "---\nstatus: done\nrating: 4\n---\nBody\n", conflicts: 0 });
  expect(run(base, base.replace("doing", "done"), base.replace("doing", "blocked")))
    .toEqual({ text: "---\nstatus: done\nrating: 5\n---\nBody\n", conflicts: 1 });
});

test("the same change made on both sides is applied once", () => {
  // A task ticked on both sides, and a separate paragraph edited here: "[x]", never "[xx]".
  const base = "- [ ] call\n\nSome text";
  expect(run(base, "- [x] call\n\nSome text, edited", "- [x] call\n\nSome text")).toEqual({ text: "- [x] call\n\nSome text, edited", conflicts: 0 });
  // The same line added at the same place on both sides.
  expect(run("a\nc", "a\nb\nc", "a\nb\nc")).toEqual({ text: "a\nb\nc", conflicts: 0 });
});

test("different lines added at the same place conflict", () => {
  expect(run("a\nc", "a\nmine\nc", "a\ntheirs\nc")).toEqual({ text: "a\nmine\nc", conflicts: 1 });
});

test("a conflict keeps the merge of the other hunks", () => {
  const base = "one\ntwo\nthree\nfour";
  expect(run(base, "one!\ntwo\nthree\nfour", "one?\ntwo\nthree\nFOUR")).toEqual({ text: "one!\ntwo\nthree\nFOUR", conflicts: 1 });
});

test("a whole line deleted on one side and the next line edited on the other", () => {
  expect(run("a\nb\nc", "a\nc", "a\nb\nC")).toEqual({ text: "a\nC", conflicts: 0 });
});

test("nothing changed outside, or nothing changed here", () => {
  expect(run("a\nb", "a\nb typed", "a\nb")).toEqual({ text: "a\nb typed", conflicts: 0 });
  expect(run("a\nb", "a\nb", "a\nb synced")).toEqual({ text: "a\nb synced", conflicts: 0 });
});

test("the copy keeps the note's folder and has no colon", () => {
  expect(conflictCopyStem("Notes/Compost.md", new Date(2026, 11, 8, 9, 5))).toBe("Notes/Compost (conflicted copy 2026-12-08 0905)");
  expect(conflictCopyStem("v1.2/README", new Date(2026, 0, 2, 13, 0))).toBe("v1.2/README (conflicted copy 2026-01-02 1300)");
});

test("a late peer merge keeps one remote-only insertion and both equal insertions", () => {
  const base = "alpha\ngap\nomega";
  const localBefore = "alphax\ngap\nomega0";
  const remote = "alpha\nNEW\ngap\nomega0";
  const merged = merge3(base, localBefore, remote).changes.apply(Text.of(localBefore.split("\n"))).toString();
  // Typing on alpha after merge3 has already put NEW in once.
  const current = merged.replace("alphax", "alphaxx");
  const changes = mergeLate(base, localBefore, current, remote);
  expect(changes).not.toBeNull();
  expect(changes!.apply(Text.of(current.split("\n"))).toString()).toBe("alphaxx\nNEW\ngap\nomega00");
});

test("a late peer merge still refuses an overlap it cannot separate", () => {
  // Both turned "a" into "b". One also removed the line break. The lines read alike, and the
  // character ranges still overlap, so there is no separated merge.
  const base = "a\nb";
  const localBefore = "b\nb";
  const remote = "bb";
  expect(merge3(base, localBefore, remote)).toMatchObject({ conflicts: 0, overlaps: true });
  expect(mergeTyped(base, localBefore, remote)).toBeNull();
  expect(mergeLate(base, localBefore, "b\nb\nx", remote)).toBeNull();
});

test("typing in one window and then the next keeps both on one line, the first one's first", () => {
  const typed = (base: string, local: string, remote: string) => {
    const changes = mergeTyped(base, local, remote);
    return changes && changes.apply(Text.of(local.split("\n"))).toString();
  };
  expect(typed("zero", "zero two", "zero one")).toBe("zero one two");
  expect(typed("a b", "a b!", "x a b")).toBe("x a b!");
  // The same change on both sides is made once.
  expect(typed("see [[Old]]", "see [[New]] too", "see [[New]]")).toBe("see [[New]] too");
  // One side replaced what the other changed: not for this to say.
  expect(typed("Meet at 9", "Meet at ten", "Meet at 10")).toBe(null);
});
