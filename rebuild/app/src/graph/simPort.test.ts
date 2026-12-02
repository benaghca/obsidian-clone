import { expect, test } from "vitest";
import type { LinkIndex } from "../api";
import { buildGraph } from "./data";
import { Simulation } from "./sim";
import { createSimClient, type GraphSim } from "./simClient";
import { attachSim, type SimScope, type SimToMain, type SimToWorker } from "./simPort";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(pred: () => boolean, message: string) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > 2000) throw new Error(message);
    await sleep(10);
  }
}

/** The worker side of a MessageChannel. `manual` ticks only on `step`. */
function client(manual: boolean) {
  const channel = new MessageChannel();
  attachSim(channel.port1 as unknown as SimScope, { manual });
  const sim = createSimClient(() => ({
    post(data, transfer) {
      if (transfer) channel.port2.postMessage(data, transfer);
      else channel.port2.postMessage(data);
    },
    // dispose() posts stop first. Close after that message can run, or the
    // timer in the non-manual worker keeps the port alive.
    close() {
      setTimeout(() => {
        channel.port1.close();
        channel.port2.close();
      }, 30);
    },
    set onmessage(fn: ((data: SimToMain) => void) | null) {
      channel.port2.onmessage = (event: MessageEvent<SimToMain>) => fn?.(event.data);
    },
  }));
  return sim;
}

async function shutdown(sim: GraphSim) {
  sim.dispose();
  await sleep(40);
}

/** Wait until the worker has adopted this graph (a new position buffer). */
async function adopted(sim: GraphSim) {
  const placed = sim.x;
  await waitUntil(() => sim.x !== placed, "worker did not adopt the graph");
}

/** One tick on both sides. Manual mode ticks only the posted step. */
async function both(sim: GraphSim, ref: Simulation) {
  const seen = sim.ticks;
  ref.tick();
  sim.step();
  await waitUntil(() => sim.ticks === seen + 1, "step did not tick");
}

function same(sim: GraphSim, ref: Simulation) {
  expect(Array.from(sim.x)).toEqual(Array.from(ref.x));
  expect(Array.from(sim.y)).toEqual(Array.from(ref.y));
  expect(Array.from(sim.vx)).toEqual(Array.from(ref.vx));
  expect(Array.from(sim.vy)).toEqual(Array.from(ref.vy));
}

const pair = [{ source: 0, target: 1 }];

test("positions stay in lockstep with a simulation on this thread, including a new node", async () => {
  const ref = new Simulation();
  const sim = client(true);
  try {
    ref.setGraph(["a", "b"], pair, () => undefined);
    sim.resume();
    sim.setGraph(["a", "b"], pair, () => undefined);
    await adopted(sim);
    for (let i = 0; i < 20; i++) await both(sim, ref);
    expect(sim.ticks).toBe(20);
    same(sim, ref);

    // Copied first: setGraph replaces the position arrays before it asks
    // which nodes are already placed.
    const prev: Record<string, [number, number, number, number]> = {
      a: [ref.x[0], ref.y[0], ref.vx[0], ref.vy[0]],
      b: [ref.x[1], ref.y[1], ref.vx[1], ref.vy[1]],
    };
    const links = [{ source: 0, target: 1 }, { source: 2, target: 1 }];
    ref.setGraph(["a", "b", "c"], links, (id) => prev[id]);
    sim.setGraph(["a", "b", "c"], links, (id) => prev[id]);
    await adopted(sim);
    expect(sim.ticks).toBe(0);
    for (let i = 0; i < 5; i++) await both(sim, ref);
    same(sim, ref);
  } finally {
    await shutdown(sim);
  }
});

test("a graph prepared in steps keeps the worker's latest positions for the nodes it keeps", async () => {
  const ref = new Simulation();
  const sim = client(true);
  try {
    ref.setGraph(["a", "b"], pair, () => undefined);
    sim.resume();
    sim.setGraph(["a", "b"], pair, () => undefined);
    await adopted(sim);
    for (let i = 0; i < 20; i++) await both(sim, ref);
    same(sim, ref);

    // The view's update path: kept nodes are named by their current index and read
    // when the graph goes in, so they must be the worker's positions, not the ones
    // the page placed at the first install.
    const links = [{ source: 0, target: 1 }, { source: 2, target: 1 }];
    const kept = (id: string) => ({ a: 0, b: 1 } as Record<string, number>)[id];
    const prepared = sim.prepareGraph(["a", "b", "c"], links, kept);
    const refPrepared = ref.prepareGraph(["a", "b", "c"], links, kept);
    let step = prepared.next();
    while (!step.done) step = prepared.next();
    let refStep = refPrepared.next();
    while (!refStep.done) refStep = refPrepared.next();
    const atA = [ref.x[0], ref.y[0]];
    ref.installGraph(refStep.value);
    sim.installGraph(step.value);
    expect([sim.x[0], sim.y[0]]).toEqual(atA);
    same(sim, ref);
    await adopted(sim);
    for (let i = 0; i < 5; i++) await both(sim, ref);
    same(sim, ref);
  } finally {
    await shutdown(sim);
  }
});

test("heat set in the same turn as the graph is the heat that ticks", async () => {
  const ref = new Simulation();
  const sim = client(true);
  try {
    ref.setGraph(["a", "b"], pair, () => undefined);
    ref.alpha = 0.3;
    sim.resume();
    sim.setGraph(["a", "b"], pair, () => undefined, (layout) => {
      layout.alpha = 0.3;
    });
    await adopted(sim);
    await both(sim, ref);
    same(sim, ref);
  } finally {
    await shutdown(sim);
  }
});

test("a drag pins the node where the pointer is, and dropping it lets it move", async () => {
  const ref = new Simulation();
  const sim = client(true);
  try {
    ref.setGraph(["a", "b", "c"], [{ source: 0, target: 1 }, { source: 1, target: 2 }], () => undefined);
    sim.resume();
    sim.setGraph(["a", "b", "c"], [{ source: 0, target: 1 }, { source: 1, target: 2 }], () => undefined);
    await adopted(sim);
    for (let i = 0; i < 5; i++) await both(sim, ref);

    const wx = ref.x[0] + 40;
    const wy = ref.y[0] - 25;
    ref.fixed[0] = 1;
    ref.x[0] = wx;
    ref.y[0] = wy;
    ref.vx[0] = ref.vy[0] = 0;
    ref.alphaTarget = 0.3;
    ref.reheat(0.3);
    sim.pin(0, wx, wy);
    expect([sim.x[0], sim.y[0]]).toEqual([wx, wy]);
    await both(sim, ref);
    expect(sim.x[0]).toBe(wx);
    expect(sim.y[0]).toBe(wy);
    same(sim, ref);

    const wx2 = wx + 15;
    const wy2 = wy - 8;
    ref.x[0] = wx2;
    ref.y[0] = wy2;
    ref.vx[0] = ref.vy[0] = 0;
    sim.move(0, wx2, wy2);
    await both(sim, ref);
    expect([sim.x[0], sim.y[0]]).toEqual([wx2, wy2]);
    same(sim, ref);

    ref.fixed[0] = 0;
    ref.alphaTarget = 0;
    sim.unpin(0);
    await both(sim, ref);
    same(sim, ref);
  } finally {
    await shutdown(sim);
  }
});

test("pausing or closing the graph stops the simulation", async () => {
  const sim = client(false);
  try {
    sim.resume();
    sim.setGraph(["a", "b", "c"], [{ source: 0, target: 1 }, { source: 1, target: 2 }], () => undefined);
    const placed = sim.x;
    await waitUntil(() => sim.x !== placed && sim.ticks >= 3, "simulation did not start");
    sim.pause();
    await sleep(80);
    const paused = sim.ticks;
    sim.step();
    await sleep(220);
    expect(sim.ticks).toBe(paused);

    sim.dispose();
    await sleep(80);
    const closed = sim.ticks;
    await sleep(250);
    expect(sim.ticks).toBe(closed);
  } finally {
    await shutdown(sim);
  }
});

test("the local graph's neighbourhood is what the worker lays out", async () => {
  const notes = ["A.md", "B.md", "C.md", "D.md", "sub/E.md", "Lonely.md"];
  const index: LinkIndex = {
    outgoing: { "A.md": ["B.md", "C.md"], "B.md": ["A.md"], "C.md": ["D.md"], "D.md": ["sub/E.md"] },
    markdown: { "sub/E.md": ["A.md", "pic.png"] },
    unresolved: { "A.md": ["Someday"], "B.md": ["someday"] },
  };
  const model = buildGraph(
    { notes, attachments: [], links: index },
    { showTags: false, showAttachments: false, hideUnresolved: true, showOrphans: true, local: { center: "C.md", depth: 1, incoming: true, outgoing: true, neighbors: false } },
  );
  expect(model.nodes.map((n) => n.label).sort()).toEqual(["A", "C", "D"]);
  const ids = model.nodes.map((n) => n.id);
  const links = model.links.map((l) => ({ source: l.source, target: l.target }));
  const ref = new Simulation();
  const sim = client(true);
  try {
    ref.setGraph(ids, links, () => undefined);
    sim.resume();
    sim.setGraph(ids, links, () => undefined);
    await adopted(sim);
    for (let i = 0; i < 15; i++) await both(sim, ref);
    same(sim, ref);
    expect(sim.x.length).toBe(3);
  } finally {
    await shutdown(sim);
  }
});

test("closing before the first graph message terminates the worker once", () => {
  let opened = 0;
  let closed = 0;
  const sim = createSimClient(() => {
    opened++;
    return {
      post() {},
      close() {
        closed++;
      },
      set onmessage(_fn: ((data: SimToMain) => void) | null) {},
    };
  });
  expect(opened).toBe(1);
  sim.dispose();
  sim.resume();
  sim.setGraph(["a", "b"], pair, () => undefined);
  sim.dispose();
  expect(opened).toBe(1);
  expect(closed).toBe(1);
});

test("a busy page keeps one position snapshot and a drag does not wait", async () => {
  const n = 20_000;
  const ids = Array.from({ length: n }, (_, i) => String(i));
  const forces = new Simulation().forces;
  const zeros = () => new Float64Array(n);
  const posted: Extract<SimToMain, { type: "state" }>[] = [];
  let unacked = 0;
  let maxUnacked = 0;
  const scope: SimScope = {
    postMessage(message) {
      if (message.type !== "state") return;
      posted.push(message);
      unacked++;
      maxUnacked = Math.max(maxUnacked, unacked);
    },
    onmessage: null,
  };
  attachSim(scope, { manual: true });
  const send = (data: SimToWorker) => {
    if (data.type === "ack" && unacked > 0) unacked--;
    scope.onmessage?.call(scope, { data } as MessageEvent<SimToWorker>);
  };
  send({
    type: "graph",
    gen: 1,
    ctrl: 1,
    run: true,
    ids,
    ls: Int32Array.of(0),
    lt: Int32Array.of(1),
    x: zeros(),
    y: zeros(),
    vx: zeros(),
    vy: zeros(),
    rng: 1,
    alpha: 1,
    alphaTarget: 0,
    forces,
  });
  const started = performance.now();
  for (let i = 0; i < 3; i++) send({ type: "step" });
  const tickMs = performance.now() - started;
  expect(posted).toHaveLength(1);
  expect(maxUnacked).toBe(1);
  expect(posted[0].tick).toBe(0);
  send({ type: "ack" });
  expect(posted).toHaveLength(2);
  expect(posted[1].tick).toBe(3);
  expect(posted[1].x.length).toBe(n);
  expect(maxUnacked).toBe(1);
  expect(unacked).toBe(1);

  // The settled snapshot is the one that is kept, not an intermediate tick.
  const small: SimScope = {
    postMessage(message) {
      if (message.type === "state") smallPosted.push(message);
    },
    onmessage: null,
  };
  const smallPosted: Extract<SimToMain, { type: "state" }>[] = [];
  attachSim(small, { manual: true });
  const stepSmall = (data: SimToWorker) => small.onmessage?.call(small, { data } as MessageEvent<SimToWorker>);
  stepSmall({
    type: "graph",
    gen: 1,
    ctrl: 1,
    run: true,
    ids: ["a", "b"],
    ls: Int32Array.of(0),
    lt: Int32Array.of(1),
    x: new Float64Array(2),
    y: new Float64Array(2),
    vx: new Float64Array(2),
    vy: new Float64Array(2),
    rng: 1,
    alpha: 1,
    alphaTarget: 0,
    forces,
  });
  for (let i = 0; i < 400; i++) stepSmall({ type: "step" });
  expect(smallPosted).toHaveLength(1);
  stepSmall({ type: "ack" });
  expect(smallPosted).toHaveLength(2);
  expect(smallPosted[1].settled).toBe(true);

  const sim = client(true);
  try {
    sim.resume();
    const pinAt = performance.now();
    sim.setGraph(ids, [{ source: 0, target: 1 }], () => undefined);
    const placed = sim.x[0];
    sim.pin(0, placed + 30, -4);
    const pinMs = performance.now() - pinAt;
    expect(sim.x[0]).toBe(placed + 30);
    expect(sim.y[0]).toBe(-4);
    console.log(`p4 queue depth 1 across 3 ticks of ${n} (${tickMs.toFixed(1)} ms); pin ${pinMs.toFixed(2)} ms`);
  } finally {
    await shutdown(sim);
  }
}, 60_000);

test("a shrink during a drag settles and the page accepts the cooled state", async () => {
  const channel = new MessageChannel();
  const sent: SimToWorker[] = [];
  attachSim(channel.port1 as unknown as SimScope, { manual: true });
  const sim = createSimClient(() => ({
    post(data, transfer) {
      sent.push(data);
      if (transfer) channel.port2.postMessage(data, transfer);
      else channel.port2.postMessage(data);
    },
    close() {
      setTimeout(() => {
        channel.port1.close();
        channel.port2.close();
      }, 30);
    },
    set onmessage(fn: ((data: SimToMain) => void) | null) {
      channel.port2.onmessage = (event: MessageEvent<SimToMain>) => fn?.(event.data);
    },
  }));
  try {
    sim.resume();
    sim.setGraph(["a", "b", "c"], [{ source: 0, target: 1 }, { source: 1, target: 2 }], () => undefined);
    await adopted(sim);
    sim.pin(2, 5, 6);
    sim.setGraph(["a"], [], () => undefined, (layout) => {
      layout.alpha = 0.0012;
    });
    sim.unpin(2);
    const pinAt = sent.findIndex((msg) => msg.type === "pin");
    const graph = sent.slice(pinAt + 1).find((msg) => msg.type === "graph");
    expect(graph && graph.type === "graph" && graph.alphaTarget).toBe(0);
    expect(sent.slice(pinAt + 1).some((msg) => msg.type === "unpin")).toBe(false);
    const placed = sim.x;
    await waitUntil(() => sim.x !== placed && sim.x.length === 1, "the shrunk graph's state was rejected");
    let guard = 0;
    while (!sim.settled && guard < 40) {
      const seen = sim.ticks;
      sim.step();
      await waitUntil(() => sim.ticks !== seen || sim.settled, "step did not land");
      guard++;
    }
    expect(sim.settled).toBe(true);
    expect(guard).toBeLessThan(40);
  } finally {
    await shutdown(sim);
  }
});

test("a built graph with no nodes is settled and does not keep ticking", async () => {
  const sim = client(false);
  try {
    sim.resume();
    sim.setGraph([], [], () => undefined);
    expect(sim.settled).toBe(true);
    const ticks = sim.ticks;
    await sleep(80);
    expect(sim.settled).toBe(true);
    expect(sim.ticks).toBe(ticks);
    sim.setGraph(["a", "b"], pair, () => undefined);
    expect(sim.settled).toBe(false);
  } finally {
    await shutdown(sim);
  }
});
