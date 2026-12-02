// The UI thread's end of the simulation protocol. It places a new graph
// synchronously, so the first paint already has nodes, then hands that
// snapshot to the worker. Later ticks arrive as transferred buffers. A node
// being dragged is pinned here immediately and in the worker before its next
// tick, so the pointer never waits on a round trip and the springs see the
// same point.

import { ALPHA_MIN, type Forces, type SimGraph, Simulation } from "./sim";
import type { SimLink, SimToMain, SimToWorker } from "./simPort";

export interface SimBox {
  post(data: SimToWorker, transfer?: Transferable[]): void;
  close(): void;
  onmessage: ((data: SimToMain) => void) | null;
  /** The client sets this. The box calls it when the worker fails to start or dies. */
  onfailure?: ((err: unknown) => void) | null;
}

export interface LayoutTune {
  alpha: number;
  reheat(alpha: number): void;
}

type Place = [number, number, number, number];

/** A graph prepared in steps (`GraphSim.prepareGraph`) for `GraphSim.installGraph`. */
export type PreparedGraph = SimGraph & { ids: readonly string[] };

export interface GraphSim {
  x: Float64Array;
  y: Float64Array;
  vx: Float64Array;
  vy: Float64Array;
  readonly settled: boolean;
  ticks: number;
  onUpdate: (() => void) | null;
  /** Fired once each time the layout cools to a stop. */
  onSettle: (() => void) | null;
  /** Dev probe: how many ticks the worker has posted, and whether it is still running. */
  onActivity: ((ticks: number, live: boolean) => void) | null;
  /** The worker never started, or it died. Ticks continue on this thread. */
  onLost: (() => void) | null;
  setGraph(ids: readonly string[], links: readonly SimLink[], known: (id: string) => Place | undefined, adjust?: (layout: LayoutTune) => void): void;
  /**
   * `setGraph` in two parts: this works out the new graph in steps (it yields) without
   * touching the layout. `known` gives a node's place and speed, or the index of the
   * current node whose place and speed it keeps (read when it is installed).
   */
  prepareGraph(ids: readonly string[], links: readonly SimLink[], known: (id: string) => number | Place | undefined): Generator<void, PreparedGraph>;
  /** Put a prepared graph in place, then hand it to the worker. */
  installGraph(g: PreparedGraph, adjust?: (layout: LayoutTune) => void): void;
  reheat(alpha: number): void;
  setAlpha(alpha: number): void;
  setAlphaTarget(alphaTarget: number): void;
  setForces(forces: Forces): void;
  pin(i: number, x: number, y: number): void;
  move(i: number, x: number, y: number): void;
  unpin(i: number): void;
  /** The worker finished a paint. A drag point held while it was busy can go out. */
  painted(): void;
  pause(): void;
  resume(): void;
  /** One worker tick. Tests use it; the view never does. */
  step(): void;
  dispose(): void;
}

export function createSimClient(open: () => SimBox): GraphSim {
  const local = new Simulation();
  let box: SimBox | null = null;
  let gen = 0;
  let ctrl = 0;
  let running = false;
  let disposed = false;
  /** "worker" until construction or a later failure hands the ticks back to `local`. */
  let mode: "worker" | "local" = "worker";
  let localTimer: ReturnType<typeof setTimeout> | null = null;
  let wasSettled = false;
  let rng = 1;
  let alpha = local.alpha;
  let alphaTarget = local.alphaTarget;
  let forces: Forces = { ...local.forces };
  const pins = new Map<number, { x: number; y: number }>();
  /** One drag move is posted. A newer point waits until the worker answers. */
  let moveFlight = false;
  let pendingMove: { gen: number; i: number; x: number; y: number } | null = null;

  function endMoveFlight() {
    moveFlight = false;
    const next = pendingMove;
    pendingMove = null;
    if (!next || next.gen !== gen || !pins.has(next.i) || mode !== "worker") return;
    moveFlight = true;
    post({ type: "move", gen: next.gen, i: next.i, x: next.x, y: next.y });
  }

  const clearLocalTimer = () => {
    if (localTimer !== null) clearTimeout(localTimer);
    localTimer = null;
  };

  function armLocal() {
    if (mode !== "local" || !running || disposed || localTimer !== null || local.n === 0 || local.settled) return;
    localTimer = setTimeout(() => {
      localTimer = null;
      if (mode !== "local" || !running || disposed || local.n === 0) return;
      if (!local.settled) {
        local.tick();
        sim.ticks++;
      }
      alpha = local.alpha;
      alphaTarget = local.alphaTarget;
      rng = local.rng;
      note();
      armLocal();
    }, 16);
  }

  function closeBox() {
    const current = box;
    if (!current) return;
    box = null;
    try {
      current.post({ type: "stop" });
    } catch {
      // The port can already be closed.
    }
    try {
      current.close();
    } catch {
      // terminate can throw once the worker is gone
    }
  }

  /** Copy the positions the view is showing into the on-thread simulation and keep ticking there. */
  function failLocal(err: unknown) {
    if (mode === "local") return;
    mode = "local";
    pendingMove = null;
    moveFlight = false;
    console.error("graph worker unavailable; simulating on the page", err);
    if (sim.x !== local.x && local.n > 0 && local.n === sim.x.length) {
      local.x.set(sim.x);
      local.y.set(sim.y);
      local.vx.set(sim.vx);
      local.vy.set(sim.vy);
      sim.x = local.x;
      sim.y = local.y;
      sim.vx = local.vx;
      sim.vy = local.vy;
    }
    local.alpha = alpha;
    local.alphaTarget = alphaTarget;
    local.rng = rng;
    if (local.n > 0) local.fixed.fill(0);
    for (const [i, pin] of pins) {
      if (i >= 0 && i < local.n) {
        local.fixed[i] = 1;
        local.x[i] = pin.x;
        local.y[i] = pin.y;
        local.vx[i] = 0;
        local.vy[i] = 0;
      }
    }
    closeBox();
    if (!disposed) sim.onLost?.();
    if (running) armLocal();
  }

  const sim: GraphSim = {
    x: local.x,
    y: local.y,
    vx: local.vx,
    vy: local.vy,
    ticks: 0,
    onUpdate: null,
    onSettle: null,
    onActivity: null,
    onLost: null,
    get settled() {
      // Nothing to integrate. The worker (and the page fallback) both skip
      // ticking zero nodes, so a hot alpha would never cool and the view
      // would keep asking for frames. An empty vault and a filter with no
      // matches are already at rest.
      if (pins.size > 0) return false;
      if (local.n === 0) return true;
      return alpha < ALPHA_MIN && alphaTarget === 0;
    },
    setGraph(ids, links, known, adjust) {
      const steps = sim.prepareGraph(ids, links, known);
      for (;;) {
        const step = steps.next();
        if (step.done) return sim.installGraph(step.value, adjust);
      }
    },
    *prepareGraph(ids, links, known) {
      const g = yield* local.prepareGraph(ids, links, known);
      return { ...g, ids: [...ids] };
    },
    installGraph(g, adjust) {
      gen++;
      ctrl++;
      // A drag's heat is the pin. The pin map is about to be cleared, so the
      // graph message must not carry that 0.3 or the worker stays hot after
      // the node is gone and every later state is rejected.
      const droppedPins = pins.size > 0;
      pins.clear();
      pendingMove = null;
      if (droppedPins) alphaTarget = 0;
      // Nodes kept from the current graph keep the places on screen: the worker's
      // latest positions (pins written over them), not the ones placed at the last install.
      if (sim.x !== local.x && sim.x.length === local.n) {
        local.x.set(sim.x);
        local.y.set(sim.y);
        local.vx.set(sim.vx);
        local.vy.set(sim.vy);
      }
      local.rng = rng;
      local.forces = forces;
      local.alpha = alpha;
      local.alphaTarget = alphaTarget;
      local.installGraph(g);
      adjust?.({
        get alpha() {
          return local.alpha;
        },
        set alpha(value: number) {
          local.alpha = value;
        },
        reheat(value: number) {
          local.reheat(value);
        },
      });
      sim.x = local.x;
      sim.y = local.y;
      sim.vx = local.vx;
      sim.vy = local.vy;
      alpha = local.alpha;
      alphaTarget = local.alphaTarget;
      rng = local.rng;
      wasSettled = sim.settled;
      if (mode === "local") {
        if (running) armLocal();
        return;
      }
      const x = local.x.slice();
      const y = local.y.slice();
      const vx = local.vx.slice();
      const vy = local.vy.slice();
      // Copies: the page's simulation keeps its own link arrays.
      const ls = g.ls.slice();
      const lt = g.lt.slice();
      post(
        {
          type: "graph",
          gen,
          ctrl,
          run: running,
          ids: [...g.ids],
          ls,
          lt,
          x,
          y,
          vx,
          vy,
          rng,
          alpha,
          alphaTarget,
          forces,
        },
        [x.buffer, y.buffer, vx.buffer, vy.buffer, ls.buffer, lt.buffer],
      );
    },
    reheat(value) {
      local.reheat(value);
      alpha = local.alpha;
      if (!sim.settled) wasSettled = false;
      if (mode === "local") {
        if (running) armLocal();
        return;
      }
      if (gen === 0) return;
      post({ type: "reheat", gen, alpha: value });
    },
    setAlpha(value) {
      local.alpha = alpha = value;
      if (!sim.settled) wasSettled = false;
      if (mode === "local") {
        if (running) armLocal();
        return;
      }
      if (gen === 0) return;
      post({ type: "alpha", gen, alpha: value });
    },
    setAlphaTarget(value) {
      local.alphaTarget = alphaTarget = value;
      if (!sim.settled) wasSettled = false;
      if (mode === "local") {
        if (running) armLocal();
        return;
      }
      if (gen === 0) return;
      post({ type: "target", gen, alphaTarget: value });
    },
    setForces(next) {
      forces = { ...next };
      local.forces = forces;
      if (mode === "local" || gen === 0) return;
      post({ type: "forces", gen, forces });
    },
    pin(i, x, y) {
      pendingMove = null;
      pins.set(i, { x, y });
      alphaTarget = 0.3;
      alpha = Math.max(alpha, 0.3);
      ctrl++;
      if (mode === "local") {
        if (i >= 0 && i < local.n) {
          local.fixed[i] = 1;
          local.x[i] = x;
          local.y[i] = y;
          local.vx[i] = 0;
          local.vy[i] = 0;
          local.alphaTarget = 0.3;
          local.reheat(0.3);
          alpha = local.alpha;
          alphaTarget = local.alphaTarget;
        }
        if (running) armLocal();
        note();
        return;
      }
      if (i < sim.x.length) {
        sim.x[i] = x;
        sim.y[i] = y;
        sim.vx[i] = 0;
        sim.vy[i] = 0;
      }
      post({ type: "pin", gen, ctrl, i, x, y });
      note();
    },
    move(i, x, y) {
      const pin = pins.get(i);
      if (pin) {
        pin.x = x;
        pin.y = y;
      }
      if (mode === "local") {
        if (i >= 0 && i < local.n && local.fixed[i]) {
          local.x[i] = x;
          local.y[i] = y;
          local.vx[i] = 0;
          local.vy[i] = 0;
        }
        note();
        return;
      }
      if (i < sim.x.length) {
        sim.x[i] = x;
        sim.y[i] = y;
      }
      if (moveFlight) {
        pendingMove = { gen, i, x, y };
        return;
      }
      moveFlight = true;
      post({ type: "move", gen, i, x, y });
    },
    unpin(i) {
      const pending = pendingMove;
      pendingMove = null;
      // The node left this graph. Bumping ctrl for an unpin the worker
      // rejects would leave the page ahead of every later state.
      if (i < 0 || i >= local.n) {
        pins.delete(i);
        return;
      }
      if (pending && pending.i === i && pending.gen === gen && mode === "worker" && pins.has(i)) {
        post({ type: "move", gen, i, x: pending.x, y: pending.y });
        moveFlight = true;
      }
      pins.delete(i);
      alphaTarget = 0;
      ctrl++;
      if (mode === "local") {
        if (i >= 0 && i < local.n) local.fixed[i] = 0;
        local.alphaTarget = 0;
        if (running) armLocal();
        note();
        return;
      }
      post({ type: "unpin", gen, ctrl, i });
    },
    painted() {
      endMoveFlight();
    },
    pause() {
      if (!running) return;
      running = false;
      clearLocalTimer();
      if (mode === "worker" && gen !== 0) post({ type: "pause" });
      sim.onActivity?.(sim.ticks, false);
    },
    resume() {
      if (disposed || running) return;
      running = true;
      if (mode === "local") {
        armLocal();
        sim.onActivity?.(sim.ticks, !sim.settled);
        return;
      }
      if (gen === 0) return;
      post({ type: "resume" });
      sim.onActivity?.(sim.ticks, !sim.settled);
    },
    step() {
      if (gen === 0) return;
      if (mode === "local") {
        if (!running || local.n === 0 || local.settled) return;
        local.tick();
        sim.ticks++;
        alpha = local.alpha;
        alphaTarget = local.alphaTarget;
        rng = local.rng;
        note();
        return;
      }
      post({ type: "step" });
    },
    dispose() {
      disposed = true;
      running = false;
      clearLocalTimer();
      closeBox();
      sim.onActivity?.(sim.ticks, false);
    },
  };

  function post(data: SimToWorker, transfer?: Transferable[]) {
    if (disposed || mode !== "worker" || !box) return;
    try {
      box.post(data, transfer);
    } catch (err) {
      failLocal(err);
    }
  }

  function onState(msg: SimToMain) {
    if (msg.type !== "state") return;
    endMoveFlight();
    if (!disposed && mode === "worker") post({ type: "ack" });
    sim.ticks = msg.tick;
    if (disposed) {
      sim.onActivity?.(sim.ticks, false);
      return;
    }
    if (msg.gen !== gen || msg.ctrl < ctrl) {
      sim.onActivity?.(sim.ticks, running && !sim.settled);
      return;
    }
    sim.x = msg.x;
    sim.y = msg.y;
    sim.vx = msg.vx;
    sim.vy = msg.vy;
    rng = msg.rng;
    alpha = msg.alpha;
    alphaTarget = msg.alphaTarget;
    for (const [i, pin] of pins) {
      if (i < sim.x.length) {
        sim.x[i] = pin.x;
        sim.y[i] = pin.y;
        sim.vx[i] = 0;
        sim.vy[i] = 0;
      }
    }
    note();
  }

  function note() {
    const settled = sim.settled;
    if (settled && !wasSettled) sim.onSettle?.();
    wasSettled = settled;
    sim.onActivity?.(sim.ticks, running && !settled && !disposed);
    if (!disposed) sim.onUpdate?.();
  }

  // Own the worker before the first graph message, so closing during the
  // opening frame still terminates it. A constructor failure ticks here.
  try {
    box = open();
    box.onmessage = onState;
    box.onfailure = (err) => failLocal(err);
  } catch (err) {
    box = null;
    queueMicrotask(() => failLocal(err));
  }

  return sim;
}
