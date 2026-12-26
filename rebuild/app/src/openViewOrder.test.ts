import { beforeEach, expect, test, vi } from "vitest";
import { Layout } from "./layout";
import { pushBack, stepHistory, type Tab } from "./tabs";
import { Workspace } from "./workspace";

const gate = vi.hoisted(() => {
  const ready = new Set<string>();
  const heavy = new Set(["canvas", "base", "drawing", "graph", "localgraph"]);
  const waiters: (() => void)[] = [];
  return {
    ready,
    heavy,
    waiters,
    release() {
      const pending = waiters.splice(0);
      for (const run of pending) run();
    },
  };
});

vi.mock("./api", () => ({ api: {}, isTauri: false }));

const noteWantsBase = (text: string) => text.includes("~~~base") || text.includes("```base");

vi.mock("./viewLoad", () => ({
  kindReady: (type?: string) => !type || !gate.heavy.has(type) || gate.ready.has(type),
  notesReady: (notes: readonly string[] = []) => !notes.some(noteWantsBase) || gate.ready.has("base"),
  preloadKinds: (types: Iterable<string | undefined>, notes: readonly string[] = []) => {
    const need = [...types].filter((type): type is string => !!type && gate.heavy.has(type) && !gate.ready.has(type));
    const baseNote = notes.some(noteWantsBase) && !gate.ready.has("base");
    if (!need.length && !baseNote) return Promise.resolve();
    return new Promise<void>((resolve) => {
      gate.waiters.push(() => {
        for (const kind of need) gate.ready.add(kind);
        if (baseNote) gate.ready.add("base");
        resolve();
      });
    });
  },
}));

beforeEach(() => {
  gate.ready.clear();
  gate.waiters.splice(0);
});

function orderHost() {
  const tab = { path: "Welcome.md", back: [] as string[], forward: [] as string[], pinned: false } as unknown as Tab;
  const group = { active: tab, tabs: [tab] };
  const shown: string[] = [];
  const host = {
    opens: new WeakMap(),
    activeGroup: group,
    layout: {
      groups: () => [group],
      activeGroup: group,
      groupOf: (item: Tab) => (group.tabs.includes(item) ? group : undefined),
    },
    editors: {
      load: vi.fn(),
      shows: () => false,
      present: () => {},
      viewOf: () => ({ state: { doc: { toString: () => "", length: 0, line: () => ({ from: 0, to: 0 }) }, selection: { main: { anchor: 0, head: 0 } } }, focus: vi.fn() }),
    },
    settle: () => {},
    target: () => ({ group, tab, layoutChanged: false }),
    show: () => { shown.push(tab.type ?? "note"); },
    openAttachment: () => { shown.push("canvas"); },
  };
  return { host, shown, tab };
}

function leaf(path: string | null, type?: Tab["type"], id = path === null ? 2 : 1): Tab {
  return {
    id,
    path,
    back: [],
    forward: [],
    mode: "live",
    pinned: false,
    backlinks: false,
    memory: null,
    type,
    viewFile: type === "canvas" ? "L2.canvas" : undefined,
  };
}

function layoutHost() {
  const note = leaf("Welcome.md");
  const canvas = leaf(null, "canvas");
  const layout = new Layout(note);
  layout.addTab(layout.activeGroup, canvas);
  const shown: string[] = [];
  // The stub is not a Workspace, so the prototype supplies select, show and
  // the close helpers. Own fields stand in for the ones the constructor sets.
  const host = Object.assign(Object.create(Workspace.prototype), {
    layout,
    opens: new WeakMap(),
    origins: new WeakMap(),
    closed: [] as unknown[],
    editors: {
      shows: () => false,
      present: () => { shown.push(layout.activeGroup.active.type ?? layout.activeGroup.active.path ?? "blank"); },
      viewOf: () => ({ focus() {}, state: { doc: { length: 0, line: () => ({ from: 0, to: 0 }) }, selection: { main: { anchor: 0, head: 0 } } } }),
      rememberTab: () => {},
      drop: () => {},
      load: vi.fn(),
    },
    settle: () => {},
  });
  return { host, shown, note, canvas, group: layout.activeGroup };
}

async function flush() {
  gate.release();
  await Promise.resolve();
  await Promise.resolve();
}

test("a warm graph open replaces a canvas that is still loading", async () => {
  gate.ready.add("graph");
  const { host, shown } = orderHost();
  const opening = Workspace.prototype.open.call(host as never, "Board.canvas");
  Workspace.prototype.openView.call(host as never, "graph");
  expect(shown).toEqual(["graph"]);
  gate.release();
  await opening;
  expect(shown).toEqual(["graph"]);
});

test("opening a graph in a new tab does not cancel a canvas that is still loading", async () => {
  gate.ready.add("graph");
  const { host, shown } = orderHost();
  const opening = Workspace.prototype.open.call(host as never, "Board.canvas");
  Workspace.prototype.openView.call(host as never, "graph", "tab");
  expect(shown).toEqual(["graph"]);
  gate.release();
  await opening;
  expect(shown).toEqual(["graph", "canvas"]);
});

test("activating a cold canvas tab waits to commit it", async () => {
  const { host, shown, note, canvas, group } = layoutHost();
  Workspace.prototype.activate.call(host as never, canvas);
  expect(group.active).toBe(note);
  expect(shown).toEqual([]);
  await flush();
  expect(group.active).toBe(canvas);
  expect(shown).toEqual(["canvas"]);
});

function noteHost(paths: string[], active: string, docs: Map<string, string>) {
  const tabs = paths.map((path, index) => leaf(path, undefined, index + 1));
  const layout = new Layout(tabs[0]!);
  const group = layout.activeGroup;
  for (const tab of tabs.slice(1)) layout.addTab(group, tab);
  group.active = tabs.find((tab) => tab.path === active) ?? tabs[0]!;
  const shown: string[] = [];
  const host = Object.assign(Object.create(Workspace.prototype), {
    layout,
    opens: new WeakMap(),
    origins: new WeakMap(),
    closed: [] as unknown[],
    editors: {
      shows: () => false,
      present: () => { shown.push(group.active.path ?? group.active.type ?? "blank"); },
      viewOf: () => ({ focus() {} }),
      rememberTab: () => {},
      drop: () => {},
      scrollTop: () => 0,
      scrollTo: () => {},
      doc: (path: string) => {
        const text = docs.get(path);
        return text === undefined ? undefined : { toString: () => text };
      },
      load: vi.fn(async (path: string) => {
        if (!docs.has(path)) docs.set(path, "loaded");
        const text = docs.get(path)!;
        return { doc: { toString: () => text } };
      }),
    },
    settle: () => {},
  });
  return { host, shown, group, tabs };
}

test("a loaded note whose bases are ready commits in this turn", () => {
  gate.ready.add("base");
  const docs = new Map([["Welcome.md", "hello"], ["L2 tilde.md", "Before\n\n~~~base\n"]]);
  const { host, group, tabs } = noteHost(["Welcome.md", "L2 tilde.md"], "Welcome.md", docs);
  Workspace.prototype.activate.call(host as never, tabs[1]);
  expect(group.active).toBe(tabs[1]);
});

test("activating an unloaded base note waits to commit it", async () => {
  const docs = new Map([["Welcome.md", "hello"]]);
  const { host, group, tabs } = noteHost(["Welcome.md", "L2 tilde.md"], "Welcome.md", docs);
  const tilde = tabs[1]!;
  host.editors.load.mockImplementation(async (path: string) => {
    docs.set(path, "Before\n\n~~~base\n");
    return { doc: { toString: () => docs.get(path)! } };
  });
  Workspace.prototype.activate.call(host as never, tilde);
  expect(group.active.path).toBe("Welcome.md");
  await Promise.resolve();
  await Promise.resolve();
  expect(group.active.path).toBe("Welcome.md");
  await flush();
  expect(group.active).toBe(tilde);
});

test("closing onto an unloaded base note waits to commit it", async () => {
  const docs = new Map([["Welcome.md", "hello"]]);
  const { host, group, tabs } = noteHost(["Welcome.md", "L2 tilde.md"], "Welcome.md", docs);
  host.editors.load.mockImplementation(async (path: string) => {
    docs.set(path, "Before\n\n~~~base\n");
    return { doc: { toString: () => docs.get(path)! } };
  });
  Workspace.prototype.closeTabs.call(host as never, [tabs[0]]);
  expect(group.tabs.map((tab) => tab.path)).toEqual(["Welcome.md", "L2 tilde.md"]);
  expect(group.active.path).toBe("Welcome.md");
  await Promise.resolve();
  await Promise.resolve();
  expect(group.active.path).toBe("Welcome.md");
  await flush();
  expect(group.tabs.map((tab) => tab.path)).toEqual(["L2 tilde.md"]);
  expect(group.active.path).toBe("L2 tilde.md");
});

test("a warm close keeps its note when a cold tab was selected first", async () => {
  const a = leaf("A.md", undefined, 1);
  const c = leaf("C.md", undefined, 2);
  const b = leaf(null, "canvas", 3);
  const layout = new Layout(a);
  const group = layout.activeGroup;
  layout.addTab(group, c);
  layout.addTab(group, b, group.tabs.length);
  const shown: string[] = [];
  const host = Object.assign(Object.create(Workspace.prototype), {
    layout,
    opens: new WeakMap(),
    origins: new WeakMap(),
    closed: [] as unknown[],
    editors: {
      shows: () => false,
      present: () => { shown.push(group.active.type ?? group.active.path ?? "blank"); },
      viewOf: () => ({ focus() {} }),
      rememberTab: () => {},
      drop: () => {},
    },
    settle: () => {},
  });
  Workspace.prototype.activate.call(host as never, b);
  expect(group.active).toBe(a);
  Workspace.prototype.closeTabs.call(host as never, [a]);
  expect(group.active).toBe(c);
  expect(group.tabs).toEqual([c, b]);
  await flush();
  expect(group.active).toBe(c);
  expect(shown).not.toContain("canvas");

  gate.ready.delete("canvas");
  const kept = leaf("A.md", undefined, 4);
  const other = leaf("C.md", undefined, 5);
  const canvas = leaf(null, "canvas", 6);
  const layout2 = new Layout(kept);
  const group2 = layout2.activeGroup;
  layout2.addTab(group2, other);
  layout2.addTab(group2, canvas, group2.tabs.length);
  const again = Object.assign(Object.create(Workspace.prototype), {
    layout: layout2,
    opens: new WeakMap(),
    origins: new WeakMap(),
    closed: [] as unknown[],
    editors: host.editors,
    settle: () => {},
  });
  Workspace.prototype.activate.call(again as never, canvas);
  expect(group2.active).toBe(kept);
  Workspace.prototype.closeTabs.call(again as never, [other]);
  expect(group2.active).toBe(kept);
  expect(group2.tabs).toEqual([kept, canvas]);
  await flush();
  expect(group2.active).toBe(canvas);
});

test("history into a warm base note commits in this turn", async () => {
  gate.ready.add("base");
  const docs = new Map([["Welcome.md", "hello"], ["L2 tilde.md", "Before\n\n~~~base\n"]]);
  const { host, group, tabs } = noteHost(["Welcome.md"], "Welcome.md", docs);
  tabs[0]!.back = ["L2 tilde.md"];
  const traveling = Workspace.prototype.travel.call(host as never, -1);
  expect(group.active.path).toBe("L2 tilde.md");
  await traveling;
});

test("history into an unloaded base note waits to present it", async () => {
  const docs = new Map<string, string>([["Welcome.md", "hello"]]);
  const { host, group, tabs } = noteHost(["Welcome.md"], "Welcome.md", docs);
  tabs[0]!.back = ["L2 tilde.md"];
  host.editors.load.mockImplementation(async (path: string) => {
    docs.set(path, "Before\n\n~~~base\n");
    return { doc: { toString: () => docs.get(path)! } };
  });
  host.editors.shows = () => true;
  host.editors.scrollTop = () => 0;
  host.editors.scrollTo = () => {};
  host.editors.viewOf = () => ({ state: { doc: { length: 0 }, selection: { main: { anchor: 0, head: 0 } } }, focus() {}, dispatch() {} });
  const traveling = Workspace.prototype.travel.call(host as never, -1);
  expect(group.active.path).toBe("Welcome.md");
  await Promise.resolve();
  await Promise.resolve();
  expect(group.active.path).toBe("Welcome.md");
  await flush();
  await traveling;
  expect(group.active.path).toBe("L2 tilde.md");
});

test("closing onto a cold canvas waits, and closing the cold tab itself does not", async () => {
  const { host, note, canvas, group } = layoutHost();
  Workspace.prototype.closeTabs.call(host as never, [canvas]);
  expect(group.tabs).toEqual([note]);
  expect(group.active).toBe(note);

  const again = layoutHost();
  Workspace.prototype.closeTabs.call(again.host as never, [again.note]);
  expect(again.group.tabs).toEqual([again.note, again.canvas]);
  expect(again.group.active).toBe(again.note);
  await flush();
  expect(again.group.tabs).toEqual([again.canvas]);
  expect(again.group.active).toBe(again.canvas);
});

test("pdf, audio, and video open as views and do not load a note", async () => {
  const tab = {
    id: 1,
    path: "Welcome.md",
    back: [] as string[],
    forward: [] as string[],
    mode: "live" as const,
    pinned: false,
    backlinks: false,
    memory: null,
  } as Tab;
  const group = { active: tab, tabs: [tab] };
  const load = vi.fn(async () => ({ doc: { toString: () => "" } }));
  const host = Object.assign(Object.create(Workspace.prototype), {
    opens: new WeakMap(),
    recent: [] as string[],
    vault: { hasFile: () => true },
    layout: { groups: () => [group], activeGroup: group },
    editors: {
      load,
      shows: () => false,
      present: () => {},
      viewOf: () => ({
        state: { doc: { toString: () => "", length: 0, lines: 1, line: () => ({ from: 0, to: 0 }) }, selection: { main: { anchor: 0, head: 0 } } },
        focus() {},
        dispatch() {},
      }),
    },
    settle: () => {},
  });
  await Workspace.prototype.open.call(host, "clip.mp3");
  expect(tab).toMatchObject({ type: "audio", path: null, viewFile: "clip.mp3" });
  await Workspace.prototype.open.call(host, "movie.mp4");
  expect(tab).toMatchObject({ type: "video", path: null, viewFile: "movie.mp4" });
  await Workspace.prototype.open.call(host, "Doc.PDF");
  expect(tab).toMatchObject({ type: "pdf", path: null, viewFile: "Doc.PDF" });
  await Workspace.prototype.open.call(host, "pic.png");
  expect(tab).toMatchObject({ type: "image", path: null, viewFile: "pic.png" });
  expect(load).not.toHaveBeenCalled();
  await Workspace.prototype.open.call(host, "Note.md");
  expect(load).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledWith("Note.md");
  expect(tab.path).toBe("Note.md");
  expect(tab.type).toBeUndefined();

  load.mockClear();
  tab.back = ["clip.mp3"];
  tab.forward = [];
  tab.path = "Note.md";
  tab.type = undefined;
  tab.viewFile = undefined;
  await Workspace.prototype.travel.call(host, -1);
  expect(load).not.toHaveBeenCalled();
  expect(tab).toMatchObject({ type: "audio", path: null, viewFile: "clip.mp3" });

  tab.back = ["\0image\0clip.mp3"];
  tab.forward = [];
  tab.path = "Note.md";
  tab.type = undefined;
  tab.viewFile = undefined;
  await Workspace.prototype.travel.call(host, -1);
  expect(load).not.toHaveBeenCalled();
  expect(tab).toMatchObject({ type: "image", path: null, viewFile: "clip.mp3" });

  tab.back = ["Note.md"];
  tab.forward = [];
  tab.path = null;
  tab.type = "audio";
  tab.viewFile = "clip.mp3";
  await Workspace.prototype.travel.call(host, -1);
  expect(load).toHaveBeenCalledWith("Note.md");
  expect(tab.path).toBe("Note.md");
  expect(tab.type).toBeUndefined();
});

test("Back and Forward pass over a file taken away outside Grove, its caret with it, also while its view loads (S1208 TC)", async () => {
  const docs = new Map([["Now.md", "now"], ["One.md", "one"], ["Two.md", "two"]]);
  const files = new Set(["Board.canvas", "Late.canvas"]);
  const { host, group, tabs } = noteHost(["Now.md"], "Now.md", docs);
  const at: number[] = [];
  Object.assign(host, { vault: { hasFile: (p: string) => files.has(p) }, emit: () => {} });
  host.editors.shows = () => true;
  host.editors.viewOf = () => ({ state: { doc: { length: 9 }, selection: { main: { anchor: 5, head: 5 } } }, focus() {}, dispatch: (spec: { selection: { anchor: number } }) => at.push(spec.selection.anchor) });
  const tab = tabs[0]!;
  // One.md (caret 2), then a board, Two.md (caret 3), another board, then Now.md.
  tab.path = "One.md"; pushBack(tab, { anchor: 2, head: 2 });
  tab.path = null; tab.type = "canvas"; tab.viewFile = "Board.canvas"; pushBack(tab);
  tab.path = "Two.md"; tab.type = undefined; tab.viewFile = undefined; pushBack(tab, { anchor: 3, head: 3 });
  tab.path = null; tab.type = "canvas"; tab.viewFile = "Late.canvas"; pushBack(tab);
  tab.path = "Now.md"; tab.type = undefined; tab.viewFile = undefined;
  // Late.canvas goes while its code loads: the step before it is taken, with its own caret.
  files.delete("Board.canvas");
  const traveling = Workspace.prototype.travel.call(host as never, -1);
  expect(tab.path).toBe("Now.md");
  files.delete("Late.canvas");
  await flush();
  await traveling;
  expect([group.active.path, group.active.type, at.at(-1)]).toEqual(["Two.md", undefined, 3]);
  await Workspace.prototype.travel.call(host as never, -1);
  expect([group.active.path, at.at(-1), tab.back]).toEqual(["One.md", 2, []]);
  await Workspace.prototype.travel.call(host as never, 1);
  await Workspace.prototype.travel.call(host as never, 1);
  expect([group.active.path, tab.forward]).toEqual(["Now.md", []]);
});

test("a file that goes while Back or Forward loads its view is passed over in the pane that was asked, not the focused one (S1208 TC review r2)", async () => {
  for (const dir of [-1, 1] as const) {
    gate.ready.clear();
    const files = new Set(["Late.canvas"]);
    const { host, group: a, tabs } = noteHost(["A now.md"], "A now.md", new Map(["A now", "A step", "B now", "B step"].map((n) => [`${n}.md`, n])));
    Object.assign(host, { vault: { hasFile: (p: string) => files.has(p) }, emit: () => {} });
    const b = host.layout.split(a, "right", [leaf("B now.md", undefined, 9)]);
    const list = dir < 0 ? "back" : "forward";
    const tab = tabs[0]!, place = { anchor: 2, head: 4 };
    const note = (path: string) => Object.assign(tab, { path, type: undefined, viewFile: undefined });
    const board = () => Object.assign(tab, { path: null, type: "canvas", viewFile: "Late.canvas" });
    if (dir < 0) { note("A step.md"); pushBack(tab, place); board(); pushBack(tab); }
    else { note("A now.md"); pushBack(tab); board(); pushBack(tab); note("A step.md"); stepHistory(tab, -1, place); board(); stepHistory(tab, -1); }
    note("A now.md");
    expect(tab[list]).toEqual(["A step.md", "\0canvas\0Late.canvas"]);
    const placed: unknown[] = [], focused: unknown[] = [];
    host.editors.viewOf = ((g: unknown) => ({ state: { doc: { length: 9 } }, dispatch: (spec: { selection: unknown }) => placed.push([g, spec.selection]), focus: () => focused.push(g) })) as never;
    b.active[list] = ["B step.md"];
    host.layout.activeGroup = a;
    const traveling = Workspace.prototype.travel.call(host as never, dir);
    host.layout.activeGroup = b;
    files.delete("Late.canvas");
    await flush();
    await traveling;
    expect([a.active.path, a.active[list]]).toEqual(["A step.md", []]);
    expect([b.active.path, b.active[list]]).toEqual(["B now.md", ["B step.md"]]);
    expect(host.layout.activeGroup).toBe(b);
    // The step's own caret is put back, and the keyboard stays where it went (review r3).
    expect(placed).toEqual([[a, place]]);
    expect(focused).toEqual([]);
  }
});

test("Forward passes over a board that went after Back crossed it (S1208 TC review r2)", async () => {
  gate.ready.add("canvas");
  const files = new Set(["Board.canvas"]);
  const { host, tabs } = noteHost(["Two.md"], "Two.md", new Map([["One.md", "one"], ["Two.md", "two"]]));
  const tab = tabs[0]!;
  let caret = 3;
  Object.assign(host, { vault: { hasFile: (p: string) => files.has(p) }, emit: () => {} });
  host.editors.shows = () => true;
  host.editors.viewOf = () => ({ state: { doc: { length: 9 }, selection: { main: { anchor: caret, head: caret } } }, focus() {}, dispatch: (spec: { selection: { anchor: number } }) => (caret = spec.selection.anchor) });
  tab.path = "One.md"; pushBack(tab, { anchor: 2, head: 2 });
  tab.path = null; tab.type = "canvas"; tab.viewFile = "Board.canvas"; pushBack(tab);
  tab.path = "Two.md"; tab.type = undefined; tab.viewFile = undefined;
  await Workspace.prototype.travel.call(host as never, -1);
  expect(tab).toMatchObject({ type: "canvas", viewFile: "Board.canvas" });
  await Workspace.prototype.travel.call(host as never, -1);
  expect([tab.path, caret]).toEqual(["One.md", 2]);
  expect(tab.forward).toHaveLength(2);
  files.delete("Board.canvas");
  await Workspace.prototype.travel.call(host as never, 1);
  expect([tab.path, caret, tab.forward]).toEqual(["Two.md", 3, []]);
});
