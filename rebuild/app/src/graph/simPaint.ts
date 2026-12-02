// Drawing the graph inside the simulation worker, on a canvas the page
// transferred. Links and nodes are one bitmap, from the positions the worker
// just ticked, so the UI thread never strokes them. Browsers without
// OffscreenCanvas keep drawing on the page; this module is then unused.

import type { GraphSettings } from "../settings/schema";
import type { GraphLink, GraphModel } from "./data";
import { type Colors, drawGraph } from "./draw";

export interface PaintPicture {
  type: "picture";
  labels: string[];
  /** Link endpoints, parallel, transferred. */
  ls: Int32Array;
  lt: Int32Array;
  /** 1 when the link points both ways. */
  both: Uint8Array;
  radius: Float64Array;
  colorOf: Int16Array;
  order: Int32Array;
}

export interface PaintFrame {
  type: "frame";
  /** Identifies this camera snapshot. The page hit-tests the last one that finished painting. */
  gen: number;
  width: number;
  height: number;
  ratio: number;
  background: string;
  colors: Colors;
  cfg: GraphSettings;
  palette: string[];
  paletteAlpha: number[];
  scale: number;
  offX: number;
  offY: number;
  hover: number;
  fade: number;
  focus: number;
  follow: boolean;
  /** Sent when the hover set changes. Absent means keep the previous one. */
  highlighted?: Uint8Array;
}

export interface PaintCanvas {
  type: "canvas";
  canvas: OffscreenCanvas;
}

export type PaintToWorker = PaintCanvas | PaintPicture | PaintFrame;

export type PaintChange = "graph" | "tick" | "pin" | "move" | "unpin";

interface LiveSim {
  n: number;
  x: Float64Array;
  y: Float64Array;
}

export function isPaintMessage(data: { type?: string } | null | undefined): data is PaintToWorker {
  return !!data && (data.type === "canvas" || data.type === "picture" || data.type === "frame");
}

/**
 * Paint onto a transferred canvas. A new graph holds the previous bitmap
 * until its picture arrives, so a tick cannot draw the new positions with
 * the previous labels.
 *
 * `onPresented` runs after a paint finishes, with that frame's gen and the
 * positions that were drawn. Hit testing on the page uses those, not whatever
 * the page has moved on to since.
 */
export function createGraphPainter(
  onFills?: (fills: string[]) => void,
  onPresented?: (gen: number, x: Float64Array, y: Float64Array) => void,
) {
  let surface: OffscreenCanvas | null = null;
  let ctx: OffscreenCanvasRenderingContext2D | null = null;
  let picture: PaintPicture | null = null;
  let model: GraphModel | null = null;
  let frame: PaintFrame | null = null;
  let highlighted: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  let live: LiveSim | null = null;
  let pictureStale = false;
  let paintTimer: ReturnType<typeof setTimeout> | null = null;
  let reportFills: (() => void) | null = null;
  let ready = false;

  // A microtask would paint at the end of this message, before the next camera
  // frame or drag move already waiting on the port. One timer lets those
  // messages land first, so a slow draw is followed by the latest picture
  // instead of every superseded one.
  const schedule = () => {
    if (paintTimer !== null || !ctx) return;
    paintTimer = setTimeout(() => {
      paintTimer = null;
      paint();
    }, 0);
  };

  const paint = () => {
    if (!ctx || !surface || !frame || pictureStale || !picture || !model || !live) return;
    if (picture.labels.length !== live.n || frame.width < 1 || frame.height < 1) return;
    const bw = Math.max(1, Math.round(frame.width * frame.ratio));
    const bh = Math.max(1, Math.round(frame.height * frame.ratio));
    if (surface.width !== bw || surface.height !== bh) {
      surface.width = bw;
      surface.height = bh;
    }
    try {
      drawGraph(ctx as unknown as CanvasRenderingContext2D, {
        width: frame.width,
        height: frame.height,
        ratio: frame.ratio,
        background: frame.background,
        colors: frame.colors,
        cfg: frame.cfg,
        model,
        x: live.x,
        y: live.y,
        radius: picture.radius,
        colorOf: picture.colorOf,
        order: picture.order,
        palette: frame.palette,
        paletteAlpha: frame.paletteAlpha,
        highlighted,
        scale: frame.scale,
        offX: frame.offX,
        offY: frame.offY,
        hover: frame.hover,
        fade: frame.fade,
        focus: frame.focus,
        follow: frame.follow,
      });
    } catch (err) {
      console.error("graph worker paint", err);
      return;
    }
    reportFills?.();
    if (onPresented) {
      const x = new Float64Array(live.x);
      const y = new Float64Array(live.y);
      onPresented(frame.gen, x, y);
    }
  };

  return {
    /** True once a transferred canvas has produced a 2d context. */
    get ok() {
      return ready;
    },
    note(sim: LiveSim, why: PaintChange) {
      live = sim;
      if (why === "graph") {
        pictureStale = true;
        return;
      }
      if (pictureStale) return;
      schedule();
    },
    handle(msg: PaintToWorker) {
      if (msg.type === "canvas") {
        surface = msg.canvas;
        try {
          ctx = surface.getContext("2d", { alpha: false });
        } catch {
          ctx = null;
        }
        if (!ctx) ctx = surface.getContext("2d");
        ready = !!ctx;
        if (!ctx) {
          console.error("graph worker: OffscreenCanvas has no 2d context");
          return;
        }
        reportFills = onFills && import.meta.env.DEV ? watchFills(ctx, onFills) : null;
        schedule();
        return;
      }
      if (msg.type === "picture") {
        picture = msg;
        model = modelFrom(msg);
        pictureStale = false;
        schedule();
        return;
      }
      frame = msg;
      if (msg.highlighted) highlighted = msg.highlighted;
      schedule();
    },
  };
}

/** Dev builds: the page test reads these fill colours, because a transferred canvas is not the element's 2d context. */
function watchFills(ctx: OffscreenCanvasRenderingContext2D, onFills: (fills: string[]) => void) {
  let reported = "";
  const seen: string[] = [];
  const orig = ctx.fill;
  ctx.fill = function (this: OffscreenCanvasRenderingContext2D, ...args: Parameters<OffscreenCanvasRenderingContext2D["fill"]>) {
    seen.push(String(this.fillStyle));
    return orig.apply(this, args);
  } as unknown as OffscreenCanvasRenderingContext2D["fill"];
  return () => {
    if (!seen.length) return;
    const fills = seen.splice(0, seen.length);
    const key = fills.join("\0");
    if (key === reported) return;
    reported = key;
    onFills(fills);
  };
}

function modelFrom(picture: PaintPicture): GraphModel {
  const nodes = picture.labels.map((label) => ({ id: "", label, kind: "note" as const, weight: 1 }));
  const links = new Array<GraphLink>(picture.ls.length);
  for (let i = 0; i < picture.ls.length; i++) links[i] = { source: picture.ls[i], target: picture.lt[i], both: picture.both[i] === 1 };
  return { nodes, links, index: new Map() };
}
