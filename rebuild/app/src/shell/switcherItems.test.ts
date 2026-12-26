import { expect, test } from "vitest";
import { switcherItems } from "./switcherItems";

const notes = [
  { name: "Welcome", path: "Welcome.md" },
  { name: "Project roadmap", path: "Projects/Project roadmap.md" },
  { name: "Reading list", path: "Reading list.md" },
  { name: "Ideas", path: "Ideas.md" },
];
const creates = (q: string) => switcherItems(q, notes, [], null).some((i) => i.path === null);

test("no create row while something matches well", () => {
  expect(creates("wel")).toBe(false);
  expect(creates("roadmap")).toBe(false);
  expect(creates("rl")).toBe(false); // Reading list: two word starts
  expect(creates("proj road")).toBe(false); // two word prefixes
  expect(creates("adma")).toBe(false); // a substring of "roadmap"
  expect(creates("welcome")).toBe(false); // exact name
});

test("create row when nothing matches, or only scattered letters do", () => {
  expect(switcherItems("Meeting notes", notes, [], null)).toEqual([{ path: null, name: "Meeting notes", indices: [] }]);
  expect(creates("eoa")).toBe(true); // proj-E-ct r-OA-dmap: mid-word letters only
  const weak = switcherItems("prd", notes, [], null);
  expect(weak.map((i) => i.name)).toEqual(["Project roadmap", "prd"]); // matches first, create last
});

test("empty query lists only recent notes in order, skipping active, missing and duplicate paths", () => {
  const items = switcherItems("", notes, ["Ideas.md", "Welcome.md", "Gone.md", "Ideas.md", "Reading list.md"], "Welcome.md");
  expect(items.map((i) => i.name)).toEqual(["Ideas", "Reading list"]);
});


test("empty or stale recents do not expose unopened notes; typing still searches all notes", () => {
  expect(switcherItems("", notes, [], "Welcome.md")).toEqual([]);
  expect(switcherItems("  ", notes, ["Gone.md", "Welcome.md"], "Welcome.md")).toEqual([]);
  expect(switcherItems("proj", notes, [], "Welcome.md")[0].path).toBe("Projects/Project roadmap.md");
});

const vault = [
  { name: "Edges", path: "Notes/Edges.md" },
  { name: "2026-11-11 Grove launch sync 90", path: "Notes/Meetings/2026-11-11 Grove launch sync 90.md" },
  { name: "2026-12-22", path: "Daily/2026-12-22.md" },
  { name: "2026-12-21", path: "Daily/2026-12-21.md" },
  { name: "Launch checklist", path: "Notes/Launch checklist.md" },
  { name: "Compost", path: "Notes/Compost.md" },
];
const aliases = [
  { path: "Notes/Launch checklist.md", alias: "Kick-off" },
  { path: "Gone.md", alias: "Kick-off old" },
];

test("a folder in the query finds the note in it, and no create row is offered (S1208 TB)", () => {
  expect(switcherItems("Notes/Edges", vault, [], null)).toEqual([
    { path: "Notes/Edges.md", name: "Edges", indices: [0, 1, 2, 3, 4], folderIndices: [0, 1, 2, 3, 4] },
  ]);
  expect(switcherItems("meetings grove 90", vault, [], null).map((i) => i.path)).toEqual(["Notes/Meetings/2026-11-11 Grove launch sync 90.md"]);
  expect(switcherItems("daily 12-22", vault, [], null).map((i) => i.path)).toEqual(["Daily/2026-12-22.md"]);
  // The slash lists the folder; its bare name does not, so a note of that name can still be made.
  expect(switcherItems("Daily/", vault, [], null).map((i) => i.path)).toEqual(["Daily/2026-12-22.md", "Daily/2026-12-21.md"]);
  expect(switcherItems("Daily", vault, [], null)).toEqual([{ path: null, name: "Daily", indices: [] }]);
});

test("an alias finds its note, and no create row is offered (S1208 TB)", () => {
  expect(switcherItems("kick-off", vault, [], null, aliases)).toEqual([
    { path: "Notes/Launch checklist.md", name: "Kick-off", indices: [0, 1, 2, 3, 4, 5, 6, 7], alias: true },
  ]);
  // The note's own name wins over its alias; it is listed once.
  expect(switcherItems("launch", vault, [], null, [{ path: "Notes/Launch checklist.md", alias: "Launch list" }]).filter((i) => i.path === "Notes/Launch checklist.md"))
    .toEqual([{ path: "Notes/Launch checklist.md", name: "Launch checklist", indices: [0, 1, 2, 3, 4, 5] }]);
  // An alias typed whole comes before names that only contain it.
  expect(switcherItems("sync", vault, [], null, [{ path: "Notes/Compost.md", alias: "Sync" }]).map((i) => i.path)[0]).toBe("Notes/Compost.md");
});

test("an alias typed whole wins over every name that only contains it, its own note's too (S1208 TB review r1)", () => {
  const sync = [{ name: "Sync archive", path: "Sync archive.md" }, { name: "Sync log", path: "Sync log.md" }];
  const named = [{ path: "Sync archive.md", alias: "Sync" }];
  // Sync log is the better match by name, being shorter.
  expect(switcherItems("Sync", sync, [], null, named).map((i) => [i.path, i.name])).toEqual([["Sync archive.md", "Sync"], ["Sync log.md", "Sync log"]]);
  // A note of exactly that name still comes first, then the alias.
  expect(switcherItems("sync", [...sync, { name: "Sync", path: "Old/Sync.md" }], [], null, named).map((i) => i.path)).toEqual(["Old/Sync.md", "Sync archive.md", "Sync log.md"]);
  // With spaces, a longer name can score higher than the exact one.
  const two = [{ name: "Weekly team syncup", path: "a.md" }, { name: "Team sync", path: "b.md" }];
  expect(switcherItems("team sync", two, [], null, [{ path: "a.md", alias: "Team sync" }]).map((i) => i.path)).toEqual(["b.md", "a.md"]);
});

test("the query's words match in any order, in the name and its folder (S1208 TI)", () => {
  const files = [{ name: "Budget", path: "Work/Q4/Budget.md" }, { name: "Orion plan", path: "Work/Orion plan.md" }, { name: "Planet Orionid", path: "Planet Orionid.md" }];
  expect(switcherItems("budget q4", files, [], null)).toEqual([{ path: "Work/Q4/Budget.md", name: "Budget", indices: [0, 1, 2, 3, 4, 5], folderIndices: [5, 6] }]);
  expect(switcherItems("plan orion", files, [], null).map((i) => i.path)).toEqual(["Planet Orionid.md", "Work/Orion plan.md"]);
  // A word that is nowhere, or only inside another word: a new note's name.
  expect(switcherItems("budget q5", files, [], null)).toEqual([{ path: null, name: "budget q5", indices: [] }]);
  expect(switcherItems("lan orion", files, [], null).at(-1)).toEqual({ path: null, name: "lan orion", indices: [] });
  expect(switcherItems("c++ (new", [{ name: "New c++ (draft)", path: "x.md" }], [], null)).toHaveLength(1);
});

test("a note that is only linked to is offered after the notes there are (S1208 TI)", () => {
  const files = [{ name: "Ideas for someday", path: "Ideas for someday.md" }];
  const missing = ["Someday idea", "Work/Future thing"];
  expect(switcherItems("someday", files, [], null, [], missing)).toEqual([
    { path: "Ideas for someday.md", name: "Ideas for someday", indices: [10, 11, 12, 13, 14, 15, 16] },
    { path: null, name: "Someday idea", indices: [0, 1, 2, 3, 4, 5, 6], missing: true },
  ]);
  expect(switcherItems("future", files, [], null, [], missing).map((i) => i.name)).toEqual(["Work/Future thing"]);
  expect(switcherItems("", files, [], null, [], missing)).toEqual([]);
});
