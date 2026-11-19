// The UI thread's end of the simulation protocol. It places a new graph
// synchronously, so the first paint already has nodes, then hands that
// snapshot to the worker. Later ticks arrive as transferred buffers. A node
// being dragged is pinned here immediately and in the worker before its next
// tick, so the pointer never waits on a round trip and the springs see the
// same point.

import { ALPHA_MIN, type Forces, Simulation } from "./sim";
import type { SimLink, SimToMain, SimToWorker } from "./simPort";

export interface SimBox {
  post(data: SimToWorker, transfer?: Transferable[]): void;
  close(): void;
  onmessage: ((data: SimToMain) => void) | null;
}

export interface LayoutTune {
  alpha: number;
  reheat(alpha: number): void;
}

type Place = [number, number, number, number];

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
  setGraph(ids: readonly string[], links: readonly SimLink[], known: (id: string) => Place | undefined, adjust?: (layout: LayoutTune) => void): void;
  reheat(alpha: number): void;
  setAlpha(alpha: number): void;
  setAlphaTarget(alphaTarget: number): void;
  setForces(forces: Forces): void;
  pin(i: number, x: number, y: number): void;
  move(i: number, x: number, y: number): void;
  unpin(i: number): void;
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
  let wasSettled = false;
  let rng = 1;
  let alpha = local.alpha;
  let alphaTarget = local.alphaTarget;
  let forces: Forces = { ...local.forces };
  const pins = new Map<number, { x: number; y: number }>();

  const sim: GraphSim = {
    x: local.x,
    y: local.y,
    vx: local.vx,
    vy: local.vy,
    ticks: 0,
    onUpdate: null,
    onSettle: null,
    onActivity: null,
    get settled() {
      return alpha < ALPHA_MIN && alphaTarget === 0 && pins.size === 0;
    },
    setGraph(ids, links, known, adjust) {
      gen++;
      ctrl++;
      pins.clear();
      local.rng = rng;
      local.forces = forces;
      local.alpha = alpha;
      local.alphaTarget = alphaTarget;
      local.setGraph(ids, links, known);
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
      const x = local.x.slice();
      const y = local.y.slice();
      const vx = local.vx.slice();
      const vy = local.vy.slice();
      const ls = new Int32Array(links.length);
      const lt = new Int32Array(links.length);
      for (let i = 0; i < links.length; i++) {
        ls[i] = links[i].source;
        lt[i] = links[i].target;
      }
      post(
        {
          type: "graph",
          gen,
          ctrl,
          run: running,
          ids: [...ids],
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
      if (gen === 0) return;
      post({ type: "reheat", gen, alpha: value });
    },
    setAlpha(value) {
      local.alpha = alpha = value;
      if (!sim.settled) wasSettled = false;
      if (gen === 0) return;
      post({ type: "alpha", gen, alpha: value });
    },
    setAlphaTarget(value) {
      local.alphaTarget = alphaTarget = value;
      if (!sim.settled) wasSettled = false;
      if (gen === 0) return;
      post({ type: "target", gen, alphaTarget: value });
    },
    setForces(next) {
      forces = { ...next };
      local.forces = forces;
      if (gen === 0) return;
      post({ type: "forces", gen, forces });
    },
    pin(i, x, y) {
      pins.set(i, { x, y });
      if (i < sim.x.length) {
        sim.x[i] = x;
        sim.y[i] = y;
        sim.vx[i] = 0;
        sim.vy[i] = 0;
      }
      alphaTarget = 0.3;
      alpha = Math.max(alpha, 0.3);
      ctrl++;
      post({ type: "pin", gen, ctrl, i, x, y });
      note();
    },
    move(i, x, y) {
      const pin = pins.get(i);
      if (pin) {
        pin.x = x;
        pin.y = y;
      }
      if (i < sim.x.length) {
        sim.x[i] = x;
        sim.y[i] = y;
      }
      post({ type: "move", gen, i, x, y });
    },
    unpin(i) {
      pins.delete(i);
      alphaTarget = 0;
      ctrl++;
      post({ type: "unpin", gen, ctrl, i });
    },
    pause() {
      if (!running) return;
      running = false;
      if (gen !== 0) post({ type: "pause" });
      sim.onActivity?.(sim.ticks, false);
    },
    resume() {
      if (disposed || running) return;
      running = true;
      if (gen === 0) return;
      post({ type: "resume" });
      sim.onActivity?.(sim.ticks, !sim.settled);
    },
    step() {
      if (gen === 0) return;
      post({ type: "step" });
    },
    dispose() {
      disposed = true;
      running = false;
      if (box) {
        try {
          box.post({ type: "stop" });
        } catch {
          // The port can already be closed.
        }
        box.close();
        box = null;
      }
      sim.onActivity?.(sim.ticks, false);
    },
  };

  function post(data: SimToWorker, transfer?: Transferable[]) {
    if (disposed) return;
    if (!box) {
      box = open();
      box.onmessage = onState;
    }
    box.post(data, transfer);
  }

  function onState(msg: SimToMain) {
    if (msg.type !== "state") return;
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

  return sim;
}
