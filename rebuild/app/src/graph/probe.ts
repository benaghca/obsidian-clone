// Dev builds only: what the measuring harness reads from the graph views on
// the page (window.__graphWork and friends, window.__graphProbe). Release
// builds compile all of it out.

import { type Camera, toScreen } from "./camera";
import type { GraphModel } from "./data";

type DevWindow = {
  __graphWork?: number[];
  __graphBuilds?: { at: number; ms: number; span: number; slice: number; install: number }[];
  __graphNodes?: number;
  __graphRunning?: boolean;
  __graphProbe?: () => unknown;
  __graphSimTicks?: number;
  __graphSimLive?: boolean;
  __graphHold?: boolean;
  __graphBuildHold?: boolean;
  __graphBuildHeld?: number;
  __graphBuildPass?: number;
  __graphBuildHeldBy?: number;
};
const dev = window as unknown as DevWindow;

/** Each frame's work (ms). */
export const devStats = import.meta.env.DEV
  ? (ms: number, nodes: number, running: boolean) => {
      (dev.__graphWork ??= []).push(ms);
      dev.__graphNodes = nodes;
      dev.__graphRunning = running;
    }
  : null;

/** Dev builds: the worker's tick count, and whether that simulation is still running. */
export function noteSim(ticks: number, live: boolean) {
  if (!import.meta.env.DEV) return;
  dev.__graphSimTicks = ticks;
  dev.__graphSimLive = live;
}

/** Each model rebuild: when it ended (performance.now), its work (ms, summed over its slices), the time from start to installed (ms), its longest slice (ms, the install included), and the install alone (ms). */
export const devBuilt = import.meta.env.DEV
  ? (ms: number, span: number, slice: number, install: number) => {
      (dev.__graphBuilds ??= []).push({ at: performance.now(), ms, span, slice, install });
    }
  : null;

/** Make this graph the one `__graphProbe()` reads: a node's and an empty spot's client coordinates. */
export function setProbe(canvas: HTMLCanvasElement, cam: Camera, view: () => { model: GraphModel; x: Float64Array; y: Float64Array }, nodeAt: (x: number, y: number) => number) {
  if (!import.meta.env.DEV) return;
  dev.__graphProbe = () => {
    const { model, x, y } = view();
    const rect = canvas.getBoundingClientRect();
    const at = (i: number) => {
      const [sx, sy] = toScreen(cam, x[i], y[i]);
      return [rect.left + sx, rect.top + sy];
    };
    // The most linked node on screen (clear of the settings panel).
    let best = -1;
    for (let i = 0; i < model.nodes.length; i++) {
      const [cx, cy] = at(i);
      if (cx < rect.left + 60 || cx > rect.right - 300 || cy < rect.top + 60 || cy > rect.bottom - 60) continue;
      if (best < 0 || model.nodes[i].weight > model.nodes[best].weight) best = i;
    }
    let empty: number[] | null = null;
    for (let gy = 40; gy < cam.height - 40 && !empty; gy += 20) {
      for (let gx = 40; gx < cam.width - 300 && !empty; gx += 20) if (nodeAt(gx, gy) < 0) empty = [rect.left + gx, rect.top + gy];
    }
    return {
      node: best >= 0 ? at(best) : null,
      empty,
      scale: cam.scale,
      nodes: model.nodes.length,
      links: model.links.length,
      ids: model.nodes.map((n) => n.id),
    };
  };
}

/**
 * Tests only (review 5): while `window.__graphHold` is set, a rebuilt layout graph waits as if
 * a tick were under way, so a test can deliver a link change between preparing and installing.
 */
export const devHold = import.meta.env.DEV ? () => !!dev.__graphHold : null;

/**
 * Tests only (review 6): while `window.__graphBuildHold` is set, a rebuild of a graph already on
 * screen stops after its first step (`window.__graphBuildHeld` counts the holds), so a test can
 * deliver a link change while one is under way. Review 8: and after each later step; setting
 * `window.__graphBuildPass` to n lets it go on n steps while still held, and
 * `window.__graphBuildHeldBy` is the held build's number (a build started over gets a new one).
 */
export const devBuildHold = import.meta.env.DEV
  ? async (build: number): Promise<void> => {
      dev.__graphBuildHeld = (dev.__graphBuildHeld ?? 0) + 1;
      dev.__graphBuildHeldBy = build;
      while (dev.__graphBuildHold && !((dev.__graphBuildPass ?? 0) > 0)) await new Promise((resolve) => setTimeout(resolve, 10));
      if ((dev.__graphBuildPass ?? 0) > 0) dev.__graphBuildPass = (dev.__graphBuildPass ?? 0) - 1;
    }
  : null;
export const devBuildHolding = import.meta.env.DEV ? () => !!dev.__graphBuildHold : null;
