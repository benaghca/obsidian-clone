import { expect, test } from "vitest";
import { missingNotes } from "./quickSwitcher";

test("names linked to and not made yet: once each, notes only (S1208 TI)", () => {
  const unresolved = { "A.md": ["Someday idea", "gone.png", "../Up", "Work/Future thing.md"], "B.md": ["someday idea", "Just made", "v1.2 plan"] };
  expect(missingNotes(unresolved, (name) => name === "Just made")).toEqual(["Someday idea", "Work/Future thing", "v1.2 plan"]);
  expect(missingNotes(undefined, () => false)).toEqual([]);
});
