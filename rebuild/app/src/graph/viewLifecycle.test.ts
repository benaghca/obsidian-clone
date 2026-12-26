import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import type { Workspace } from "../workspace";
import { listeners } from "../listeners";
import { settings } from "../settings/store";
import type { GraphView } from "./view";

type Fn = (...args: unknown[]) => void;
interface FakeNode {
  tag: string;
  className: string;
  classList: { add(...xs: string[]): void; remove(...xs: string[]): void; toggle(token: string, force?: boolean): boolean; contains(token: string): boolean };
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
  children: FakeNode[];
  parentNode: FakeNode | null;
  hidden: boolean;
  value: string;
  title: string;
  tabIndex: number;
  isConnected: boolean;
  offsetWidth: number;
  offsetHeight: number;
  width: number;
  height: number;
  transferred: boolean;
  attrs: Record<string, string>;
  textContent: string;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  addEventListener(type: string, fn: Fn, opts?: unknown): void;
  removeEventListener(type: string, fn: Fn): void;
  dispatchEvent(event: { type: string; preventDefault?: () => void } & Record<string, unknown>): void;
  append(...nodes: unknown[]): void;
  appendChild(node: FakeNode): FakeNode;
  replaceChildren(...nodes: unknown[]): void;
  replaceWith(next: FakeNode): void;
  remove(): void;
  contains(node: unknown): boolean;
  querySelector(sel: string): FakeNode | null;
  focus(): void;
  blur(): void;
  setPointerCapture(): void;
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number; x: number; y: number };
  getContext(kind: string): unknown;
  toDataURL(): string;
  transferControlToOffscreen?: () => { getContext(): unknown };
  cloneNode(deep?: boolean): FakeNode;
}

const saved: Record<string, unknown> = {};
const frames: Array<FrameRequestCallback | null> = [];
let transferEnabled = false;
let seq = 0;

function fakeCtx(): unknown {
  const fn = () => fakeCtx();
  return new Proxy(fn, {
    get(_t, prop) {
      if (prop === "canvas") return { width: 1, height: 1 };
      if (typeof prop === "symbol") return undefined;
      return fakeCtx();
    },
    apply() {
      return undefined;
    },
    set() {
      return true;
    },
  });
}

function make(tag: string): FakeNode {
  const classes = new Set<string>();
  const attrs: Record<string, string> = {};
  const kids: FakeNode[] = [];
  const styleStore: Record<string, string> = {};
  const listeners = new Map<string, Set<Fn>>();
  let className = "";
  const node = {
    tag,
    attrs,
    children: kids,
    parentNode: null as FakeNode | null,
    hidden: false,
    value: "",
    title: "",
    tabIndex: 0,
    isConnected: true,
    offsetWidth: 240,
    offsetHeight: 80,
    width: tag === "canvas" ? 300 : 0,
    height: tag === "canvas" ? 150 : 0,
    transferred: false,
    textContent: "",
    idNum: ++seq,
  };
  const classList = {
    add(...xs: string[]) {
      for (const x of xs) for (const part of x.split(/\s+/)) if (part) classes.add(part);
      className = [...classes].join(" ");
    },
    remove(...xs: string[]) {
      for (const x of xs) classes.delete(x);
      className = [...classes].join(" ");
    },
    toggle(token: string, force?: boolean) {
      const next = force === undefined ? !classes.has(token) : force;
      if (next) classes.add(token);
      else classes.delete(token);
      className = [...classes].join(" ");
      return next;
    },
    contains: (token: string) => classes.has(token),
  };
  const style = new Proxy(styleStore, {
    get(t, prop) {
      if (prop === "setProperty") return (name: string, value: string) => {
        t[name] = value;
      };
      if (prop === "removeProperty") return (name: string) => {
        delete t[name];
      };
      return t[prop as string] ?? "";
    },
    set(t, prop, value) {
      t[prop as string] = String(value);
      return true;
    },
  });
  const api: FakeNode = {
    ...node,
    get className() {
      return className;
    },
    set className(value: string) {
      className = value;
      classes.clear();
      for (const part of value.split(/\s+/)) if (part) classes.add(part);
    },
    classList,
    style: style as unknown as FakeNode["style"],
    setAttribute(name, value) {
      attrs[name] = String(value);
      if (name === "value") api.value = String(value);
      if (name === "class") api.className = String(value);
    },
    getAttribute: (name) => attrs[name] ?? null,
    removeAttribute(name) {
      delete attrs[name];
    },
    addEventListener(type, fn) {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      set.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      if (typeof event.preventDefault !== "function") event.preventDefault = () => {};
      for (const fn of listeners.get(event.type) ?? []) fn(event);
    },
    append(...parts) {
      for (const part of parts) {
        if (part == null || part === false) continue;
        if (typeof part === "string") {
          const text = make("#text");
          text.textContent = part;
          text.parentNode = api;
          kids.push(text);
          continue;
        }
        const child = part as FakeNode;
        if (child.parentNode && child.parentNode !== api) child.remove();
        child.parentNode = api;
        kids.push(child);
      }
    },
    appendChild(child) {
      api.append(child);
      return child;
    },
    replaceChildren(...parts) {
      for (const child of [...kids]) child.parentNode = null;
      kids.length = 0;
      api.append(...parts);
    },
    replaceWith(next) {
      const parent = api.parentNode;
      if (!parent) return;
      const at = parent.children.indexOf(api);
      if (at >= 0) parent.children.splice(at, 1, next);
      next.parentNode = parent;
      api.parentNode = null;
    },
    remove() {
      const parent = api.parentNode;
      if (!parent) return;
      const at = parent.children.indexOf(api);
      if (at >= 0) parent.children.splice(at, 1);
      api.parentNode = null;
    },
    contains(other) {
      if (other === api) return true;
      return kids.some((child) => child.contains(other));
    },
    querySelector(sel) {
      const want = sel.startsWith(".") ? sel.slice(1) : "";
      const walk = (el: FakeNode): FakeNode | null => {
        if (want && el.classList.contains(want)) return el;
        if (!want && el.tag === sel) return el;
        for (const child of el.children) {
          const found = walk(child);
          if (found) return found;
        }
        return null;
      };
      return walk(api);
    },
    focus() {},
    blur() {},
    setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0 }),
    getContext: () => fakeCtx(),
    toDataURL: () => "data:,",
    cloneNode(deep) {
      const copy = make(tag);
      copy.className = className;
      for (const [key, value] of Object.entries(attrs)) copy.setAttribute(key, value);
      if (deep) for (const child of kids) copy.append(child.cloneNode(true));
      return copy;
    },
  };
  if (transferEnabled && tag === "canvas") {
    api.transferControlToOffscreen = () => {
      api.transferred = true;
      api.getContext = () => {
        throw new Error("canvas already transferred");
      };
      return { getContext: () => ({}) };
    };
  }
  return api;
}

function installDom() {
  const keep = ["window", "document", "requestAnimationFrame", "cancelAnimationFrame", "ResizeObserver", "MutationObserver", "getComputedStyle", "OffscreenCanvas", "Worker", "devicePixelRatio"] as const;
  for (const key of keep) saved[key] = (globalThis as unknown as Record<string, unknown>)[key];
  const document = {
    activeElement: null as unknown,
    documentElement: null as unknown as FakeNode,
    body: null as unknown as FakeNode,
    createElement: (tag: string) => make(tag),
    createElementNS: (_ns: string, tag: string) => make(tag),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
  };
  document.documentElement = make("html");
  document.body = make("body");
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = document;
  g.getComputedStyle = () => ({ backgroundColor: "rgb(255, 255, 255)", getPropertyValue: () => "" });
  g.requestAnimationFrame = (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  };
  g.cancelAnimationFrame = (id: number) => {
    frames[id - 1] = null;
  };
  class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  class MutationObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  g.ResizeObserver = ResizeObserver;
  g.MutationObserver = MutationObserver;
  g.devicePixelRatio = 1;
  g.addEventListener = () => {};
  g.removeEventListener = () => {};
  g.window = globalThis;
}

installDom();

function flushFrames(limit = 4) {
  for (let n = 0; n < limit; n++) {
    const batch = frames.splice(0, frames.length);
    let ran = false;
    for (const cb of batch) {
      if (!cb) continue;
      ran = true;
      cb(performance.now());
    }
    if (!ran) return;
  }
}

function graphProbe() {
  return (globalThis as unknown as { __graphProbe?: () => { node: number[] | null } }).__graphProbe?.();
}

/**
 * The page lays the graph out on a timer once the worker is gone. A fixed wait can return
 * before that tick when the event loop is busy, so poll until the probed node moves.
 */
async function untilNodeMoves(before: number[] | null | undefined) {
  const same = (node: number[] | null | undefined) =>
    !!node && !!before && node.length === before.length && node.every((value, index) => value === before[index]);
  const start = Date.now();
  let after = graphProbe()?.node;
  while (!after || same(after)) {
    if (Date.now() - start > 2000) break;
    await new Promise((resolve) => setTimeout(resolve, 16));
    after = graphProbe()?.node;
  }
  return after;
}

class FakeWorker {
  static all: FakeWorker[] = [];
  static boom = false;
  static rejectCanvas = false;
  static paintFails = false;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: { message?: string; error?: unknown }) => void) | null = null;
  terminated = 0;
  messages: Array<{ type?: string }> = [];
  constructor() {
    if (FakeWorker.boom) throw new Error("worker unavailable");
    FakeWorker.all.push(this);
  }
  postMessage(data: { type?: string }) {
    if (FakeWorker.rejectCanvas && data?.type === "canvas") throw new Error("transfer rejected");
    this.messages.push(data);
    if (FakeWorker.paintFails && data?.type === "canvas") {
      queueMicrotask(() => this.onmessage?.({ data: { type: "paint", ok: false } }));
    }
  }
  terminate() {
    this.terminated++;
  }
}

function useWorker() {
  FakeWorker.all = [];
  FakeWorker.boom = false;
  FakeWorker.rejectCanvas = false;
  FakeWorker.paintFails = false;
  (globalThis as unknown as { Worker: typeof FakeWorker }).Worker = FakeWorker;
}

interface HostFile {
  path: string;
  name: string;
  is_dir: boolean;
  mtime_ms: number;
  ctime_ms: number;
  size: number;
}

const note = (path: string): HostFile => ({ path, name: path, is_dir: false, mtime_ms: 1, ctime_ms: 1, size: 1 });

function workspace(files: HostFile[], links: { outgoing: Record<string, string[]> }, flush: () => Promise<boolean> = () => Promise.resolve(true)) {
  const changes = listeners<[string]>();
  const ws = {
    vault: { path: "/tmp/p4-view", files, links, isExcluded: () => false },
    active: { path: files[0]?.path ?? null },
    recent: files[0] ? [files[0].path] : [],
    editors: { flush },
    on: changes.on,
    emit: changes.emit,
  };
  return ws;
}

interface ViewHost {
  ws: Workspace;
  local: boolean;
  file?: () => string | null;
  open(): void;
  openMissing(): void;
  searchTag(): void;
  menu(): void;
}

function host(ws: ReturnType<typeof workspace>, local: boolean, file?: () => string | null): ViewHost {
  return {
    ws: ws as unknown as Workspace,
    local,
    file,
    open() {},
    openMissing() {},
    searchTag() {},
    menu() {},
  };
}

let createGraphView: (host: ViewHost) => GraphView;

beforeAll(async () => {
  ({ createGraphView } = await import("./view"));
});

afterEach(() => {
  transferEnabled = false;
  frames.length = 0;
});

afterAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete g[key];
    else g[key] = value;
  }
});

function ids(): string[] {
  const probe = (globalThis as unknown as { __graphProbe?: () => { ids?: string[] } }).__graphProbe;
  return [...(probe?.().ids ?? [])].sort();
}

function canvases(root: FakeNode): FakeNode[] {
  const found: FakeNode[] = [];
  const walk = (el: FakeNode) => {
    if (el.tag === "canvas" && el.classList.contains("graph-canvas")) found.push(el);
    for (const child of el.children) walk(child);
  };
  walk(root);
  return found;
}

test("a hidden graph rebuilds nodes and links on the first frame it is shown", async () => {
  useWorker();
  const files = [note("A.md"), note("B.md")];
  const links: { outgoing: Record<string, string[]> } = { outgoing: { "A.md": ["B.md"] } };
  const ws = workspace(files, links);
  const view = createGraphView(host(ws, false));
  view.setActive(true);
  flushFrames();
  expect(ids()).toEqual(["A.md", "B.md"]);

  view.setActive(false);
  files.push(note("C.md"));
  links.outgoing["B.md"] = ["C.md"];
  ws.emit("files");
  ws.emit("links");
  expect(ids()).toEqual(["A.md", "B.md"]);

  view.setActive(true);
  flushFrames(1);
  expect(ids()).toEqual(["A.md", "B.md", "C.md"]);
  view.dispose();
});

test("a hidden local graph rebuilds its neighbourhood and follows a note change", async () => {
  useWorker();
  const files = [note("A.md"), note("B.md"), note("C.md"), note("D.md"), note("Lonely.md")];
  const links: { outgoing: Record<string, string[]> } = { outgoing: { "A.md": ["C.md"], "C.md": ["D.md"] } };
  let center = "C.md";
  const ws = workspace(files, links);
  const view = createGraphView(host(ws, true, () => center));
  view.setActive(true);
  flushFrames();
  expect(ids()).toEqual(["A.md", "C.md", "D.md"]);

  view.setActive(false);
  links.outgoing = { "C.md": ["B.md"] };
  ws.emit("links");
  expect(ids()).toEqual(["A.md", "C.md", "D.md"]);
  view.setActive(true);
  flushFrames(1);
  expect(ids()).toEqual(["B.md", "C.md"]);

  view.setActive(false);
  center = "Lonely.md";
  view.refresh();
  expect(ids()).toEqual(["B.md", "C.md"]);
  view.setActive(true);
  flushFrames(1);
  expect(ids()).toEqual(["Lonely.md"]);
  view.dispose();
});

test("closing before the first frame, or while the first rebuild is pending, terminates the worker once", async () => {
  useWorker();
  const early = createGraphView(host(workspace([note("A.md")], { outgoing: {} }), false));
  early.dispose();
  expect(FakeWorker.all).toHaveLength(1);
  expect(FakeWorker.all[0].terminated).toBe(1);

  useWorker();
  const graph = settings.get("graph.json") as { showTags: boolean };
  const prev = graph.showTags;
  graph.showTags = true;
  try {
    const pending = createGraphView(host(workspace([note("A.md"), note("B.md")], { outgoing: { "A.md": ["B.md"] } }, () => new Promise(() => {})), false));
    pending.setActive(true);
    flushFrames(1);
    pending.dispose();
    expect(FakeWorker.all).toHaveLength(1);
    expect(FakeWorker.all[0].terminated).toBe(1);
    expect(FakeWorker.all[0].messages.some((msg) => msg.type === "graph")).toBe(false);
  } finally {
    graph.showTags = prev;
  }
});

test("a failed rebuild is not retried on every frame", async () => {
  useWorker();
  const graph = settings.get("graph.json") as { showTags: boolean };
  const prev = graph.showTags;
  graph.showTags = true;
  let calls = 0;
  try {
    const view = createGraphView(
      host(workspace([note("A.md")], { outgoing: {} }, () => {
        calls++;
        return Promise.reject(new Error("search down"));
      }), false),
    );
    view.setActive(true);
    flushFrames(5);
    await Promise.resolve();
    expect(calls).toBe(1);
    view.dispose();
  } finally {
    graph.showTags = prev;
  }
});

test("a worker that cannot be constructed still lays the graph out on the page", async () => {
  useWorker();
  FakeWorker.boom = true;
  const view = createGraphView(host(workspace([note("A.md"), note("B.md")], { outgoing: { "A.md": ["B.md"] } }), false));
  await Promise.resolve();
  view.setActive(true);
  flushFrames();
  expect(ids()).toEqual(["A.md", "B.md"]);
  const before = graphProbe()?.node;
  expect(before).toBeTruthy();
  const after = await untilNodeMoves(before);
  expect(after).toBeTruthy();
  expect(after).not.toEqual(before);
  expect(FakeWorker.all).toHaveLength(0);
  view.dispose();
});

test("an asynchronous worker failure keeps the graph and terminates the worker once", async () => {
  useWorker();
  const view = createGraphView(host(workspace([note("A.md"), note("B.md")], { outgoing: { "A.md": ["B.md"] } }), false));
  const worker = FakeWorker.all[0];
  worker.onerror?.({ message: "startup failed", error: new Error("startup failed") });
  expect(worker.terminated).toBe(1);
  view.setActive(true);
  flushFrames();
  expect(ids()).toEqual(["A.md", "B.md"]);
  const before = graphProbe()?.node;
  expect(await untilNodeMoves(before)).not.toEqual(before);
  view.dispose();
  expect(worker.terminated).toBe(1);
});

test("a transfer or a worker context failure replaces the canvas and still draws", async () => {
  useWorker();
  transferEnabled = true;
  (globalThis as unknown as { OffscreenCanvas: new (w: number, h: number) => { getContext(): unknown } }).OffscreenCanvas = class {
    constructor(_w: number, _h: number) {}
    getContext() {
      return {};
    }
  };
  FakeWorker.rejectCanvas = true;
  const rejected = createGraphView(host(workspace([note("A.md")], { outgoing: {} }), false));
  const rejectedCanvas = canvases(rejected.el as unknown as FakeNode);
  expect(rejectedCanvas).toHaveLength(1);
  expect(rejectedCanvas[0].transferred).toBe(false);
  expect(rejectedCanvas[0].getContext("2d")).toBeTruthy();
  expect(FakeWorker.all[0].terminated).toBe(0);
  rejected.dispose();
  expect(FakeWorker.all[0].terminated).toBe(1);

  useWorker();
  FakeWorker.paintFails = true;
  const failed = createGraphView(host(workspace([note("A.md")], { outgoing: {} }), false));
  await Promise.resolve();
  const painted = canvases(failed.el as unknown as FakeNode);
  expect(painted).toHaveLength(1);
  expect(painted[0].transferred).toBe(false);
  expect(painted[0].getContext("2d")).toBeTruthy();
  expect(FakeWorker.all[0].terminated).toBe(0);
  failed.setActive(true);
  flushFrames();
  expect(ids()).toEqual(["A.md"]);
  failed.dispose();
  expect(FakeWorker.all[0].terminated).toBe(1);
});

function armOffscreen() {
  transferEnabled = true;
  (globalThis as unknown as { OffscreenCanvas: new (w: number, h: number) => { getContext(): unknown } }).OffscreenCanvas = class {
    constructor(_w: number, _h: number) {}
    getContext() {
      return {};
    }
  };
}

function cssSize(node: FakeNode): { width: number; height: number; styleWidth: string; styleHeight: string } {
  const style = node.style as unknown as { width: string; height: string };
  return { width: node.width, height: node.height, styleWidth: style.width, styleHeight: style.height };
}

test("a paint failure or worker error after measuring replaces the canvas at the pane size", async () => {
  useWorker();
  armOffscreen();
  const ws = () => host(workspace([note("A.md"), note("B.md")], { outgoing: { "A.md": ["B.md"] } }), false);

  const painted = createGraphView(ws());
  painted.setActive(true);
  flushFrames();
  const paintWorker = FakeWorker.all[0];
  paintWorker.onmessage?.({ data: { type: "paint", ok: false } });
  const paintCanvas = canvases(painted.el as unknown as FakeNode)[0];
  expect(cssSize(paintCanvas)).toEqual({ width: 800, height: 600, styleWidth: "800px", styleHeight: "600px" });
  expect(paintCanvas.transferred).toBe(false);
  painted.dispose();

  useWorker();
  const broken = createGraphView(ws());
  broken.setActive(true);
  flushFrames();
  const errWorker = FakeWorker.all[0];
  errWorker.onerror?.({ message: "worker died", error: new Error("worker died") });
  const errCanvas = canvases(broken.el as unknown as FakeNode)[0];
  expect(cssSize(errCanvas)).toEqual({ width: 800, height: 600, styleWidth: "800px", styleHeight: "600px" });
  expect(errCanvas.width).not.toBe(300);
  expect(errCanvas.height).not.toBe(150);
  broken.dispose();
});

test("a click hits the node on the last presented frame", async () => {
  useWorker();
  armOffscreen();
  const opened: string[] = [];
  const viewHost = host(workspace([note("A.md"), note("B.md")], { outgoing: { "A.md": ["B.md"] } }), false);
  viewHost.open = ((path: string) => opened.push(path)) as unknown as ViewHost["open"];
  const view = createGraphView(viewHost);
  view.setActive(true);
  flushFrames();
  const worker = FakeWorker.all[0];
  const frame = [...worker.messages].reverse().find((msg) => msg.type === "frame") as { gen: number } | undefined;
  const graph = [...worker.messages].reverse().find((msg) => msg.type === "graph") as { gen: number; ctrl: number } | undefined;
  expect(frame?.gen).toBeGreaterThan(0);
  // Screen centre-left is world (-300, -200) at the measured 800×600 camera.
  // The bitmap shows B there. The page has since moved A there and zoomed.
  worker.onmessage?.({
    data: { type: "presented", gen: frame!.gen, x: Float64Array.of(10000, -300), y: Float64Array.of(10000, -200) },
  });
  worker.onmessage?.({
    data: {
      type: "state",
      gen: graph!.gen,
      ctrl: graph!.ctrl,
      tick: 1,
      x: Float64Array.of(-300, 10000),
      y: Float64Array.of(-200, 10000),
      vx: new Float64Array(2),
      vy: new Float64Array(2),
      rng: 1,
      alpha: 1,
      alphaTarget: 0,
      settled: false,
    },
  });
  const canvas = canvases(view.el as unknown as FakeNode)[0];
  canvas.dispatchEvent({ type: "wheel", clientX: 100, clientY: 100, deltaY: -200, deltaMode: 0, ctrlKey: false, preventDefault() {} });
  const at = { clientX: 100, clientY: 100, button: 0, pointerId: 1, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {} };
  canvas.dispatchEvent({ ...at, type: "pointerdown" });
  canvas.dispatchEvent({ ...at, type: "pointerup" });
  expect(opened).toEqual(["B.md"]);
  view.dispose();
});

function lastMsg<T>(worker: FakeWorker, type: string): T {
  const msg = [...worker.messages].reverse().find((item) => item.type === type);
  if (!msg) throw new Error(`no ${type} message`);
  return msg as T;
}

function pointerAt(canvas: FakeNode, type: string, x: number, y: number) {
  canvas.dispatchEvent({
    type,
    clientX: x,
    clientY: y,
    button: 0,
    pointerId: 1,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    preventDefault() {},
  });
}

function presentAt(worker: FakeWorker, gen: number, x: Float64Array, y: Float64Array) {
  worker.onmessage?.({ data: { type: "presented", gen, x, y } });
}

/** Screen (100, 100) is world (-300, -200) on the 800×600 camera. */
function place(n: number, at: number): { x: Float64Array; y: Float64Array } {
  const x = new Float64Array(n).fill(10000);
  const y = new Float64Array(n).fill(10000);
  x[at] = -300;
  y[at] = -200;
  return { x, y };
}

function dropGraphSettingsWrite() {
  const store = settings as unknown as {
    timers: Map<string, number>;
    retryTimers: Map<string, number>;
    failed: Set<string>;
  };
  const pending = store.timers.get("graph.json");
  if (pending) clearTimeout(pending);
  store.timers.delete("graph.json");
  const retry = store.retryTimers.get("graph.json");
  if (retry) clearTimeout(retry);
  store.retryTimers.delete("graph.json");
  store.failed.delete("graph.json");
}

test("an empty filter draws its empty state and the frame queue drains before and after clearing it", async () => {
  useWorker();
  armOffscreen();
  const prev = (settings.get("graph.json") as { search: string }).search;
  try {
    expect(settings.set("graph.json", "search", "file:zzzz-none")).toBe(true);
    dropGraphSettingsWrite();
    const view = createGraphView(host(workspace([note("A.md"), note("B.md")], { outgoing: { "A.md": ["B.md"] } }), false));
    view.setActive(true);
    flushFrames(8);
    expect(ids()).toEqual([]);
    expect(FakeWorker.all[0].messages.some((msg) => msg.type === "picture" || msg.type === "frame")).toBe(true);
    expect(frames.some(Boolean)).toBe(false);

    expect(settings.set("graph.json", "search", "")).toBe(true);
    dropGraphSettingsWrite();
    flushFrames(3);
    expect(ids()).toEqual(["A.md", "B.md"]);
    expect(frames.some(Boolean)).toBe(true);

    const worker = FakeWorker.all[0];
    const graph = [...worker.messages].reverse().find((msg) => msg.type === "graph") as { gen: number; ctrl: number };
    worker.onmessage?.({
      data: {
        type: "state",
        gen: graph.gen,
        ctrl: graph.ctrl,
        tick: 1,
        x: new Float64Array(2),
        y: new Float64Array(2),
        vx: new Float64Array(2),
        vy: new Float64Array(2),
        rng: 1,
        alpha: 0,
        alphaTarget: 0,
        settled: true,
      },
    });
    flushFrames(8);
    expect(frames.some(Boolean)).toBe(false);
    view.dispose();
  } finally {
    settings.set("graph.json", "search", prev);
    dropGraphSettingsWrite();
  }
});

test("a filter between press and release opens the pressed note", async () => {
  useWorker();
  armOffscreen();
  const opened: string[] = [];
  const files = [note("A.md"), note("B.md"), note("C.md")];
  const links: { outgoing: Record<string, string[]> } = { outgoing: { "A.md": ["B.md"], "B.md": ["C.md"] } };
  const viewHost = host(workspace(files, links), false);
  viewHost.open = ((path: string) => opened.push(path)) as unknown as ViewHost["open"];
  const view = createGraphView(viewHost);
  view.setActive(true);
  flushFrames();
  const worker = FakeWorker.all[0];
  const first = lastMsg<{ gen: number }>(worker, "frame");
  const shown = place(3, 1);
  presentAt(worker, first.gen, shown.x, shown.y);
  const canvas = canvases(view.el as unknown as FakeNode)[0];
  pointerAt(canvas, "pointerdown", 100, 100);
  files.splice(0, 1);
  delete links.outgoing["A.md"];
  view.refresh();
  flushFrames();
  expect(ids()).toEqual(["B.md", "C.md"]);
  const next = lastMsg<{ gen: number }>(worker, "frame");
  presentAt(worker, next.gen, place(2, 1).x, place(2, 1).y);
  pointerAt(canvas, "pointerup", 100, 100);
  expect(opened).toEqual(["B.md"]);
  view.dispose();
});

test("a press opens nothing when its note leaves the graph before release", async () => {
  useWorker();
  armOffscreen();
  const opened: string[] = [];
  const files = [note("A.md"), note("B.md"), note("C.md")];
  const links: { outgoing: Record<string, string[]> } = { outgoing: { "A.md": ["B.md"], "B.md": ["C.md"] } };
  const viewHost = host(workspace(files, links), false);
  viewHost.open = ((path: string) => opened.push(path)) as unknown as ViewHost["open"];
  const view = createGraphView(viewHost);
  view.setActive(true);
  flushFrames();
  const worker = FakeWorker.all[0];
  const first = lastMsg<{ gen: number }>(worker, "frame");
  presentAt(worker, first.gen, place(3, 1).x, place(3, 1).y);
  const canvas = canvases(view.el as unknown as FakeNode)[0];
  pointerAt(canvas, "pointerdown", 100, 100);
  files.splice(1, 1);
  links.outgoing = { "A.md": ["C.md"] };
  view.refresh();
  flushFrames();
  expect(ids()).toEqual(["A.md", "C.md"]);
  const next = lastMsg<{ gen: number }>(worker, "frame");
  presentAt(worker, next.gen, place(2, 0).x, place(2, 0).y);
  pointerAt(canvas, "pointerup", 100, 100);
  expect(opened).toEqual([]);
  view.dispose();
});

test("a drag on the old bitmap moves the pressed note", async () => {
  useWorker();
  armOffscreen();
  const files = [note("A.md"), note("B.md"), note("C.md")];
  const links: { outgoing: Record<string, string[]> } = { outgoing: { "A.md": ["B.md"], "B.md": ["C.md"] } };
  const view = createGraphView(host(workspace(files, links), false));
  view.setActive(true);
  flushFrames();
  const worker = FakeWorker.all[0];
  const first = lastMsg<{ gen: number }>(worker, "frame");
  presentAt(worker, first.gen, place(3, 1).x, place(3, 1).y);
  files.splice(0, 1);
  delete links.outgoing["A.md"];
  view.refresh();
  flushFrames();
  expect(ids()).toEqual(["B.md", "C.md"]);
  const canvas = canvases(view.el as unknown as FakeNode)[0];
  pointerAt(canvas, "pointerdown", 100, 100);
  pointerAt(canvas, "pointermove", 120, 100);
  const pins = worker.messages.filter((msg) => msg.type === "pin") as Array<{ i: number }>;
  expect(pins.map((msg) => msg.i)).toEqual([0]);
  view.dispose();
});

test("a hover on the old bitmap lights the pressed note in the new graph", async () => {
  useWorker();
  armOffscreen();
  const files = [note("A.md"), note("B.md"), note("C.md")];
  const links: { outgoing: Record<string, string[]> } = { outgoing: { "A.md": ["B.md"], "B.md": ["C.md"] } };
  const view = createGraphView(host(workspace(files, links), false));
  view.setActive(true);
  flushFrames();
  const worker = FakeWorker.all[0];
  const first = lastMsg<{ gen: number }>(worker, "frame");
  presentAt(worker, first.gen, place(3, 1).x, place(3, 1).y);
  files.splice(0, 1);
  delete links.outgoing["A.md"];
  view.refresh();
  flushFrames();
  const posted = lastMsg<{ gen: number }>(worker, "frame");
  const canvas = canvases(view.el as unknown as FakeNode)[0];
  pointerAt(canvas, "pointermove", 100, 100);
  flushFrames();
  presentAt(worker, posted.gen, place(2, 0).x, place(2, 0).y);
  const hover = lastMsg<{ gen: number; hover: number }>(worker, "frame");
  expect(hover.gen).toBeGreaterThan(posted.gen);
  expect(hover.hover).toBe(0);
  expect(canvas.title).toBe("B.md");
  view.dispose();
});

test("a reorder during a drag keeps that note pinned", async () => {
  useWorker();
  armOffscreen();
  const files = [note("A.md"), note("B.md"), note("C.md")];
  const links: { outgoing: Record<string, string[]> } = { outgoing: { "A.md": ["B.md"], "B.md": ["C.md"] } };
  const view = createGraphView(host(workspace(files, links), false));
  view.setActive(true);
  flushFrames();
  const worker = FakeWorker.all[0];
  const first = lastMsg<{ gen: number }>(worker, "frame");
  presentAt(worker, first.gen, place(3, 1).x, place(3, 1).y);
  const canvas = canvases(view.el as unknown as FakeNode)[0];
  pointerAt(canvas, "pointerdown", 100, 100);
  pointerAt(canvas, "pointermove", 120, 100);
  const [a, b, c] = files;
  files.splice(0, 3, b, a, c);
  view.refresh();
  flushFrames();
  expect(ids()).toEqual(["A.md", "B.md", "C.md"]);
  pointerAt(canvas, "pointerup", 120, 100);
  const pins = worker.messages.filter((msg) => msg.type === "pin") as Array<{ i: number }>;
  expect(pins.map((msg) => msg.i)).toEqual([1, 0]);
  const second = worker.messages.findIndex((msg, at) => msg.type === "pin" && at > worker.messages.findIndex((item) => item.type === "pin"));
  const graph = [...worker.messages.slice(0, second)].reverse().find((msg) => msg.type === "graph") as { alphaTarget: number; ids: string[] };
  expect(graph.alphaTarget).toBe(0);
  expect(graph.ids[0]).toBe("B.md");
  const unpins = worker.messages.filter((msg) => msg.type === "unpin") as Array<{ i: number }>;
  expect(unpins.map((msg) => msg.i)).toEqual([0]);
  view.dispose();
});

test("a shrink during a drag does not release a stale index", async () => {
  useWorker();
  armOffscreen();
  const files = [note("A.md"), note("B.md"), note("C.md")];
  const links: { outgoing: Record<string, string[]> } = { outgoing: { "A.md": ["B.md"], "B.md": ["C.md"] } };
  const view = createGraphView(host(workspace(files, links), false));
  view.setActive(true);
  flushFrames();
  const worker = FakeWorker.all[0];
  const first = lastMsg<{ gen: number }>(worker, "frame");
  presentAt(worker, first.gen, place(3, 2).x, place(3, 2).y);
  const canvas = canvases(view.el as unknown as FakeNode)[0];
  pointerAt(canvas, "pointerdown", 100, 100);
  pointerAt(canvas, "pointermove", 120, 100);
  files.pop();
  delete links.outgoing["B.md"];
  view.refresh();
  flushFrames();
  expect(ids()).toEqual(["A.md", "B.md"]);
  pointerAt(canvas, "pointerup", 120, 100);
  const graphAt = worker.messages.findLastIndex((msg) => msg.type === "graph");
  const graph = worker.messages[graphAt] as { alphaTarget: number; ids: string[] };
  expect(graph.alphaTarget).toBe(0);
  expect(graph.ids).toEqual(["A.md", "B.md"]);
  const pinAt = worker.messages.findIndex((msg) => msg.type === "pin");
  expect(pinAt).toBeGreaterThanOrEqual(0);
  expect(pinAt).toBeLessThan(graphAt);
  expect((worker.messages[pinAt] as { i: number }).i).toBe(2);
  expect(worker.messages.slice(graphAt + 1).some((msg) => msg.type === "pin" || msg.type === "move" || msg.type === "unpin")).toBe(false);
  view.dispose();
});

test("a slow painter receives one camera frame and one drag move", async () => {
  useWorker();
  armOffscreen();
  const view = createGraphView(host(workspace([note("A.md"), note("B.md")], { outgoing: { "A.md": ["B.md"] } }), false));
  view.setActive(true);
  flushFrames();
  const worker = FakeWorker.all[0];
  const first = lastMsg<{ gen: number }>(worker, "frame");
  presentAt(worker, first.gen, place(2, 0).x, place(2, 0).y);
  const canvas = canvases(view.el as unknown as FakeNode)[0];
  pointerAt(canvas, "pointerdown", 100, 100);
  const framesAtPress = worker.messages.filter((msg) => msg.type === "frame").length;
  for (let i = 0; i < 6; i++) pointerAt(canvas, "pointermove", 110 + i * 20, 100);
  const movesWhileBusy = worker.messages.filter((msg) => msg.type === "move");
  expect(movesWhileBusy).toHaveLength(1);
  expect(worker.messages.filter((msg) => msg.type === "frame").length - framesAtPress).toBeLessThanOrEqual(1);
  pointerAt(canvas, "pointerup", 210, 100);
  const moves = worker.messages.filter((msg) => msg.type === "move") as Array<{ x: number; y: number }>;
  const unpins = worker.messages.filter((msg) => msg.type === "unpin");
  expect(moves).toHaveLength(2);
  expect(moves[1].x).toBe(210 - 400);
  expect(moves[1].y).toBe(100 - 300);
  expect(unpins).toHaveLength(1);
  const unpinAt = worker.messages.findIndex((msg) => msg.type === "unpin");
  const lastMoveAt = worker.messages.findLastIndex((msg) => msg.type === "move");
  expect(lastMoveAt).toBeLessThan(unpinAt);
  const pinAt = worker.messages.findIndex((msg) => msg.type === "pin");
  expect(pinAt).toBeGreaterThanOrEqual(0);
  expect(pinAt).toBeLessThan(worker.messages.findIndex((msg) => msg.type === "move"));

  const framesBeforeZoom = worker.messages.filter((msg) => msg.type === "frame").length;
  for (let i = 0; i < 6; i++) {
    canvas.dispatchEvent({ type: "wheel", clientX: 100, clientY: 100, deltaY: -40, deltaMode: 0, ctrlKey: false, preventDefault() {} });
    flushFrames(3);
  }
  const framesWhileBusy = worker.messages.filter((msg) => msg.type === "frame").length;
  expect(framesWhileBusy - framesBeforeZoom).toBeLessThanOrEqual(1);
  const inflight = lastMsg<{ gen: number }>(worker, "frame");
  presentAt(worker, inflight.gen, place(2, 0).x, place(2, 0).y);
  expect(worker.messages.filter((msg) => msg.type === "frame").length - framesWhileBusy).toBe(1);
  view.dispose();
  dropGraphSettingsWrite();
});
