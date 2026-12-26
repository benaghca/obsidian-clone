// Two windows on one vault, each with its own settings store, over one disk (S1208 TJ review r1).
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const disk = vi.hoisted(() => ({ files: new Map<string, string>(), gate: null as Promise<void> | null }));
vi.mock("../api", () => ({
  api: {
    readConfig: async (name: string) => {
      if (name.startsWith("obsidian/")) throw new Error("no-obsidian-folder");
      const text = disk.files.get(name) ?? null;
      await disk.gate; // the answer is on its way while things go on
      return text;
    },
    readConfigVersioned: async () => { throw new Error("no-obsidian-folder"); },
    writeConfig: async (name: string, text: string) => void disk.files.set(name, text),
  },
}));
vi.mock("../shell/notice", () => ({ notice: vi.fn() }));

import { setBackendRoot, setPageVault } from "../vaultRoot";
import { SettingsStore } from "./store";

const stores: SettingsStore[] = [];
const start = () => {
  const store = new SettingsStore();
  stores.push(store);
  store.shareWithWindows();
  return { store, loaded: store.load() };
};
const realBroadcastChannel = globalThis.BroadcastChannel;
let broadcastDeliveries = 0;
/** Counts deliveries. A fixed wait can return before the message when the event loop is busy. */
class CountingBroadcastChannel extends realBroadcastChannel {
  override set onmessage(handler: ((this: BroadcastChannel, ev: MessageEvent) => void) | null) {
    super.onmessage = (event: MessageEvent) => {
      broadcastDeliveries += 1;
      handler?.call(this, event);
    };
  }
  override get onmessage() {
    return super.onmessage;
  }
}
/** Wait until a settings broadcast posted for this wait has been delivered. The counter has to move: two quiet turns alone can pass before the message arrives. Quiet time starts after that delivery, and a further delivery starts it over. */
function heard(): Promise<void> {
  const started = Date.now();
  const mark = broadcastDeliveries;
  let seen = mark;
  let quiet = 0;
  return new Promise((resolve, reject) => {
    const turn = () => {
      if (Date.now() - started > 1000) {
        reject(new Error("a settings broadcast did not settle"));
        return;
      }
      if (broadcastDeliveries !== seen) {
        seen = broadcastDeliveries;
        quiet = 0;
        setTimeout(turn, 0);
        return;
      }
      if (seen === mark) {
        setTimeout(turn, 0);
        return;
      }
      quiet += 1;
      if (quiet < 2) {
        setTimeout(turn, 0);
        return;
      }
      resolve();
    };
    setTimeout(turn, 0);
  });
}
const onDisk = (name = "canvas.json") => JSON.parse(disk.files.get(name) ?? "{}") as Record<string, unknown>;
/** Hold every read's answer; the returned function lets them come. */
function hold() {
  let go!: () => void;
  disk.gate = new Promise<void>((resolve) => { go = resolve; });
  return () => { disk.gate = null; go(); };
}

beforeEach(() => {
  vi.stubGlobal("window", globalThis);
  broadcastDeliveries = 0;
  vi.stubGlobal("BroadcastChannel", CountingBroadcastChannel);
  disk.files.clear();
  disk.gate = null;
  setBackendRoot("/v");
  setPageVault("/v");
});
afterEach(() => {
  for (const store of stores.splice(0)) store.leaveWindows();
  vi.unstubAllGlobals();
});

test("a change made while another window reads the files is not lost by that window's next save", async () => {
  const main = start();
  await main.loaded;
  const was = main.store.get("canvas.json").snapToGrid, objects = main.store.get("canvas.json").snapToObjects;
  const go = hold();
  const note = start();
  await heard(); // it has read the old file, and its answer waits
  const pending = heard();
  main.store.set("canvas.json", "snapToGrid", !was);
  await main.store.flush();
  await pending;
  go();
  await note.loaded;
  expect(note.store.get("canvas.json").snapToGrid).toBe(!was);
  note.store.set("canvas.json", "snapToObjects", !objects);
  await note.store.flush();
  // After a restart both are there.
  const next = start();
  await next.loaded;
  expect(next.store.get("canvas.json")).toMatchObject({ snapToGrid: !was, snapToObjects: !objects });
});

test("a change not written yet, or just written, when a window starts reaches it", async () => {
  const main = start();
  await main.loaded;
  const was = main.store.get("canvas.json").snapToGrid;
  main.store.set("canvas.json", "snapToGrid", !was); // written half a second later
  main.store.setHotkeys("app:go-back", [{ modifiers: ["Mod"], key: "J" }]);
  expect(onDisk()).toEqual({});
  const pending = heard();
  const note = start();
  await note.loaded;
  await pending;
  expect(note.store.get("canvas.json").snapToGrid).toBe(!was);
  expect(note.store.hotkeys["app:go-back"]?.[0].key).toBe("J");
});

test("of two changes to one setting the later stands, in both windows", async () => {
  const main = start(), note = start();
  await Promise.all([main.loaded, note.loaded]);
  const now = vi.spyOn(Date, "now");
  now.mockReturnValue(2000);
  note.store.set("app.json", "tabSize", 8);
  now.mockReturnValue(1000); // made earlier, told later
  main.store.set("app.json", "tabSize", 2);
  now.mockRestore();
  await heard();
  expect([main.store.get("app.json").tabSize, note.store.get("app.json").tabSize]).toEqual([8, 8]);
});

test("a surviving window cannot replay an older grid setting after the last writer closes", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) });
  const a = start(), b = start();
  await Promise.all([a.loaded, b.loaded]);
  const { snapToGrid, snapToObjects } = a.store.get("canvas.json");
  const pendingA = heard();
  a.store.set("canvas.json", "snapToGrid", !snapToGrid);
  await a.store.flush();
  await pendingA;
  const pendingB = heard();
  b.store.set("canvas.json", "snapToGrid", snapToGrid);
  await b.store.flush();
  b.store.leaveWindows();
  await pendingB;
  const pendingC = heard();
  const c = start();
  await c.loaded;
  await pendingC;
  c.store.set("canvas.json", "snapToObjects", !snapToObjects);
  await c.store.flush();
  a.store.leaveWindows();
  c.store.leaveWindows();
  const restart = new SettingsStore();
  await restart.load();
  expect(restart.get("canvas.json")).toMatchObject({ snapToGrid, snapToObjects: !snapToObjects });
});

test("a closed writer's bookmark removal survives startup replay and an unrelated add", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) });
  const a = start(), b = start();
  await Promise.all([a.loaded, b.loaded]);
  const old = { type: "file" as const, path: "old.md", ctime: 1 };
  const pendingA = heard();
  a.store.editBookmarks([{ op: "add", item: old }]);
  await a.store.flush();
  await pendingA;
  expect(b.store.bookmarks).toEqual([old]);
  const pendingB = heard();
  b.store.editBookmarks([{ op: "remove", path: old.path }]);
  await b.store.flush();
  b.store.leaveWindows();
  await pendingB;
  const pendingC = heard();
  const c = start();
  await c.loaded;
  await pendingC;
  expect(c.store.bookmarks).toEqual([]);
  const item = { ...old, path: "new.md" };
  c.store.editBookmarks([{ op: "add", item }]);
  await c.store.flush();
  a.store.leaveWindows();
  c.store.leaveWindows();
  const restart = new SettingsStore();
  await restart.load();
  expect(restart.bookmarks).toEqual([item]);
});

test("a live bookmark batch cannot hide an earlier pending batch from the same writer", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
  });
  const channels: FakeChannel[] = [];
  let queued: { from: FakeChannel; data: unknown }[] = [];
  class FakeChannel {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    constructor(readonly name: string) { channels.push(this); }
    postMessage(data: unknown) { queued.push({ from: this, data }); }
    close() { const at = channels.indexOf(this); if (at >= 0) channels.splice(at, 1); }
  }
  // Deliver everything already queued. A reply posted while delivering waits until the current batch is done,
  // so a live batch sent before the replay request is handled is heard first.
  const deliver = () => {
    const batch = queued.splice(0);
    for (const { from, data } of batch) {
      for (const channel of [...channels]) if (channel !== from && channel.name === from.name) channel.onmessage?.({ data });
    }
  };
  const prior = globalThis.BroadcastChannel;
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  try {
    const a = start();
    deliver();
    await a.loaded;
    const x = { type: "file" as const, path: "x.md", ctime: 1 };
    const y = { ...x, path: "y.md" };
    a.store.editBookmarks([{ op: "add", item: x }]);
    deliver(); // X was broadcast before C existed
    const release = hold();
    const c = start(); // asks for recent changes; the read waits, so both messages queue
    a.store.editBookmarks([{ op: "add", item: y }]); // Y goes out before A answers
    deliver(); // C hears Y, and A answers with [X, Y]
    deliver(); // C hears that replay while it is still loading
    release();
    await c.loaded;
    expect(c.store.bookmarks).toEqual([x, y]);
    await a.store.flush();
    const z = { ...x, path: "z.md" };
    // A different writer can share X's timestamp when the clock does not move. Z is a later edit.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    c.store.editBookmarks([{ op: "add", item: z }]);
    clock.mockRestore();
    await c.store.flush();
    a.store.leaveWindows();
    c.store.leaveWindows();
    const restart = new SettingsStore();
    await restart.load();
    expect(restart.bookmarks).toEqual([x, y, z]);
  } finally {
    if (prior) vi.stubGlobal("BroadcastChannel", prior);
  }
});

test("a bookmark save does not let a live batch hide an earlier one still on its way", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
  });
  const channels: FakeChannel[] = [];
  let queued: { from: FakeChannel; data: unknown }[] = [];
  class FakeChannel {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    constructor(readonly name: string) { channels.push(this); }
    postMessage(data: unknown) { queued.push({ from: this, data }); }
    close() { const at = channels.indexOf(this); if (at >= 0) channels.splice(at, 1); }
  }
  // `hold` keeps a message for a later deliver. Replies posted while delivering wait until this batch is done.
  const deliver = (hold?: (data: unknown) => boolean) => {
    const batch = queued.splice(0);
    const later: typeof batch = [];
    for (const item of batch) {
      if (hold?.(item.data)) { later.push(item); continue; }
      for (const channel of [...channels]) if (channel !== item.from && channel.name === item.from.name) channel.onmessage?.({ data: item.data });
    }
    queued = later.concat(queued);
  };
  const drain = () => { for (let i = 0; i < 5 && queued.length; i++) deliver(); };
  const prior = globalThis.BroadcastChannel;
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  try {
    const a = start(), c = start();
    drain();
    await Promise.all([a.loaded, c.loaded]);
    drain();
    const x = { type: "file" as const, path: "x.md", ctime: 1 };
    const y = { ...x, path: "y.md" };
    a.store.editBookmarks([{ op: "add", item: x }]);
    a.store.editBookmarks([{ op: "add", item: y }]);
    deliver((data) => JSON.stringify(data).includes("x.md") && !JSON.stringify(data).includes("y.md"));
    expect(c.store.bookmarks).toEqual([y]);
    const z = { ...x, path: "z.md" };
    c.store.editBookmarks([{ op: "add", item: z }]);
    await c.store.flush();
    deliver();
    expect(c.store.bookmarks).toEqual(expect.arrayContaining([x, y, z]));
    expect(c.store.bookmarks).toHaveLength(3);
  } finally {
    if (prior) vi.stubGlobal("BroadcastChannel", prior);
  }
});

test("independent pending bookmark batches can have the same timestamp", async () => {
  const a = start(), b = start();
  await Promise.all([a.loaded, b.loaded]);
  const first = { type: "file" as const, path: "a.md", ctime: 1 };
  const second = { ...first, path: "b.md" };
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    a.store.editBookmarks([{ op: "add", item: first }]);
    b.store.editBookmarks([{ op: "add", item: second }]);
  } finally {
    now.mockRestore();
  }
  const pending = heard();
  const c = start();
  await c.loaded;
  await pending;
  expect(c.store.bookmarks).toHaveLength(2);
  expect(c.store.bookmarks).toEqual(expect.arrayContaining([first, second]));
  await a.store.flush();
  await b.store.flush();
});
