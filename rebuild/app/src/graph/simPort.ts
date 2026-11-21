// The force simulation's message protocol. The graph view speaks it from the
// UI thread; a module worker (simWorker.ts) runs it, and tests run it on a
// MessagePort. The UI thread never ticks. When the page also transfers its
// canvas, the worker draws from these positions so the UI thread never
// strokes the links either.
//
// Positions travel as transferred Float64Arrays. The simulation keeps its own
// copy, so the next tick still has them after the transfer. One snapshot is
// in flight at a time: the page acks when it has applied one, and any ticks
// in between collapse into the latest positions, including the settled one.

import type { PaintChange } from "./simPaint";
import { type Forces, Simulation } from "./sim";

export interface SimLink {
  source: number;
  target: number;
}

export type SimToWorker =
  | {
      type: "graph";
      gen: number;
      ctrl: number;
      run: boolean;
      ids: string[];
      /** Link endpoints, parallel, transferred so the UI thread does not clone one object per link. */
      ls: Int32Array;
      lt: Int32Array;
      x: Float64Array;
      y: Float64Array;
      vx: Float64Array;
      vy: Float64Array;
      rng: number;
      alpha: number;
      alphaTarget: number;
      forces: Forces;
    }
  | { type: "forces"; gen: number; forces: Forces }
  | { type: "reheat"; gen: number; alpha: number }
  | { type: "alpha"; gen: number; alpha: number }
  | { type: "target"; gen: number; alphaTarget: number }
  | { type: "pin"; gen: number; ctrl: number; i: number; x: number; y: number }
  | { type: "move"; gen: number; i: number; x: number; y: number }
  | { type: "unpin"; gen: number; ctrl: number; i: number }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "stop" }
  | { type: "step" }
  | { type: "ack" };

export type SimToMain =
  | { type: "ready" }
  | { type: "paint"; ok: boolean }
  | {
      type: "state";
      gen: number;
      ctrl: number;
      tick: number;
      x: Float64Array;
      y: Float64Array;
      vx: Float64Array;
      vy: Float64Array;
      rng: number;
      alpha: number;
      alphaTarget: number;
      settled: boolean;
    }
  | { type: "presented"; gen: number; x: Float64Array; y: Float64Array };

export interface SimScope {
  postMessage(message: SimToMain, transfer: Transferable[]): void;
  onmessage: ((this: SimScope, ev: MessageEvent<SimToWorker>) => void) | null;
}

const FRAME_MS = 16;

/**
 * Own one simulation and answer `scope`'s messages. With `manual`, nothing
 * ticks until a `step` message (the tests). Otherwise a tick is scheduled
 * about every 16 ms while the graph is open and still cooling, which is the
 * pace the layout used when it ran on the UI thread.
 */
export function attachSim(scope: SimScope, opts?: { manual?: boolean; afterChange?: (sim: Simulation, why: PaintChange) => void }) {
  const manual = opts?.manual ?? false;
  const sim = new Simulation();
  const changed = (why: PaintChange) => opts?.afterChange?.(sim, why);
  let gen = 0;
  let ctrl = 0;
  let tick = 0;
  let paused = true;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Snapshots the page has not acked. Further ticks overwrite `held` instead of queueing. */
  let inflight = 0;
  let held: Extract<SimToMain, { type: "state" }> | null = null;

  const snapshot = (): Extract<SimToMain, { type: "state" }> => ({
    type: "state",
    gen,
    ctrl,
    tick,
    x: new Float64Array(sim.x),
    y: new Float64Array(sim.y),
    vx: new Float64Array(sim.vx),
    vy: new Float64Array(sim.vy),
    rng: sim.rng,
    alpha: sim.alpha,
    alphaTarget: sim.alphaTarget,
    settled: sim.settled,
  });

  const deliver = (msg: Extract<SimToMain, { type: "state" }>) => {
    inflight++;
    scope.postMessage(msg, [msg.x.buffer, msg.y.buffer, msg.vx.buffer, msg.vy.buffer]);
  };

  const postState = () => {
    if (stopped) return;
    if (inflight >= 1) {
      if (!held || held.x.length !== sim.n) held = snapshot();
      else {
        held.gen = gen;
        held.ctrl = ctrl;
        held.tick = tick;
        held.x.set(sim.x);
        held.y.set(sim.y);
        held.vx.set(sim.vx);
        held.vy.set(sim.vy);
        held.rng = sim.rng;
        held.alpha = sim.alpha;
        held.alphaTarget = sim.alphaTarget;
        held.settled = sim.settled;
      }
      return;
    }
    deliver(snapshot());
  };

  const release = () => {
    if (inflight > 0) inflight--;
    if (held && inflight < 1) {
      const msg = held;
      held = null;
      deliver(msg);
    }
  };

  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const arm = () => {
    if (manual || paused || stopped || timer !== null || sim.n === 0 || sim.settled) return;
    const spent = performance.now() - last;
    timer = setTimeout(tickOnce, Math.max(0, FRAME_MS - spent));
  };

  let last = 0;
  const tickOnce = () => {
    timer = null;
    if (paused || stopped || sim.n === 0) return;
    if (sim.settled) {
      postState();
      return;
    }
    last = performance.now();
    sim.tick();
    tick++;
    postState();
    changed("tick");
    arm();
  };

  const current = (msgGen: number) => msgGen === gen && !stopped;

  scope.onmessage = (ev) => {
    const msg = ev.data;
    if (stopped && msg.type !== "stop") return;
    switch (msg.type) {
      case "graph": {
        gen = msg.gen;
        ctrl = msg.ctrl;
        tick = 0;
        sim.forces = msg.forces;
        sim.alphaTarget = msg.alphaTarget;
        sim.rng = msg.rng;
        const links: SimLink[] = new Array(msg.ls.length);
        for (let i = 0; i < msg.ls.length; i++) links[i] = { source: msg.ls[i], target: msg.lt[i] };
        let i = 0;
        sim.setGraph(msg.ids, links, () => {
          const at = i++;
          return [msg.x[at], msg.y[at], msg.vx[at], msg.vy[at]];
        });
        sim.alpha = msg.alpha;
        sim.rng = msg.rng;
        paused = !msg.run;
        clearTimer();
        held = null;
        postState();
        changed("graph");
        arm();
        break;
      }
      case "forces":
        if (!current(msg.gen)) return;
        sim.forces = msg.forces;
        break;
      case "reheat":
        if (!current(msg.gen)) return;
        sim.reheat(msg.alpha);
        arm();
        break;
      case "alpha":
        if (!current(msg.gen)) return;
        sim.alpha = msg.alpha;
        arm();
        break;
      case "target":
        if (!current(msg.gen)) return;
        sim.alphaTarget = msg.alphaTarget;
        arm();
        break;
      case "pin":
        if (!current(msg.gen) || msg.i < 0 || msg.i >= sim.n) return;
        ctrl = msg.ctrl;
        sim.fixed[msg.i] = 1;
        sim.x[msg.i] = msg.x;
        sim.y[msg.i] = msg.y;
        sim.vx[msg.i] = 0;
        sim.vy[msg.i] = 0;
        sim.alphaTarget = 0.3;
        sim.reheat(0.3);
        changed("pin");
        arm();
        break;
      case "move":
        if (!current(msg.gen) || !sim.fixed[msg.i]) return;
        sim.x[msg.i] = msg.x;
        sim.y[msg.i] = msg.y;
        sim.vx[msg.i] = 0;
        sim.vy[msg.i] = 0;
        changed("move");
        break;
      case "unpin":
        if (!current(msg.gen) || msg.i < 0 || msg.i >= sim.n) return;
        ctrl = msg.ctrl;
        sim.fixed[msg.i] = 0;
        sim.alphaTarget = 0;
        changed("unpin");
        break;
      case "pause":
        paused = true;
        clearTimer();
        break;
      case "resume":
        if (stopped) return;
        paused = false;
        arm();
        break;
      case "stop":
        stopped = true;
        paused = true;
        held = null;
        clearTimer();
        break;
      case "ack":
        release();
        break;
      case "step":
        if (!manual || paused || stopped) return;
        tickOnce();
        break;
    }
  };
}
