import { expect, test } from "vitest";
import type { GraphSettings } from "../settings/schema";
import { createGraphPainter, isPaintMessage, type PaintFrame, type PaintToWorker } from "./simPaint";
import { attachSim, type SimScope, type SimToWorker } from "./simPort";

const forces = { center: 0.5, repel: 10, link: 1, distance: 250 };

function fakeCanvas() {
  const canvas = {
    width: 300,
    height: 150,
    getContext() {
      const fn = () => fn;
      return new Proxy(fn, {
        get(_t, prop) {
          if (prop === "canvas") return canvas;
          if (typeof prop === "symbol") return undefined;
          return fn;
        },
        apply() {
          return undefined;
        },
        set() {
          return true;
        },
      });
    },
  };
  return canvas;
}

const colors = {
  node: "#888",
  unresolved: "#888",
  tag: "#888",
  attachment: "#888",
  focused: "#888",
  highlight: "#888",
  line: "#ccc",
  lineHighlight: "#08c",
  text: "#111",
  arrow: "#333",
  font: "sans-serif",
};

const cfg = { nodeSizeMultiplier: 1, lineSizeMultiplier: 1, showArrow: false, textFadeMultiplier: 0 } as GraphSettings;

function frame(gen: number, scale: number): PaintFrame {
  return {
    type: "frame",
    gen,
    width: 800,
    height: 600,
    ratio: 1,
    background: "#fff",
    colors,
    cfg,
    palette: ["#888"],
    paletteAlpha: [1],
    scale,
    offX: 0,
    offY: 0,
    hover: -1,
    fade: 0,
    focus: -1,
    follow: false,
  };
}

async function until(pred: () => boolean, message: string) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > 1000) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** A zero-delay paint timer. Several turns let one already queued land; a wall-clock pause can expire first. */
async function settlePaintTimers() {
  for (let turn = 0; turn < 8; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
}

test("camera frames already queued draw once, as the latest frame", async () => {
  const presented: Array<{ gen: number; x: number; y: number }> = [];
  const painter = createGraphPainter(undefined, (gen, x, y) => presented.push({ gen, x: x[0], y: y[0] }));
  const channel = new MessageChannel();
  channel.port1.onmessage = (ev: MessageEvent<PaintToWorker>) => painter.handle(ev.data);
  painter.handle({ type: "canvas", canvas: fakeCanvas() as unknown as OffscreenCanvas });
  painter.handle({
    type: "picture",
    labels: ["A"],
    ls: new Int32Array(0),
    lt: new Int32Array(0),
    both: new Uint8Array(0),
    radius: Float64Array.of(8),
    colorOf: Int16Array.of(0),
    order: Int32Array.of(0),
  });
  const live = { n: 1, x: Float64Array.of(4), y: Float64Array.of(7) };
  painter.note(live, "tick");
  painter.handle(frame(1, 1));
  await until(() => presented.length === 1, "the first frame did not paint");

  channel.port2.postMessage(frame(2, 2));
  channel.port2.postMessage(frame(3, 3));
  channel.port2.postMessage(frame(4, 4));
  await until(() => presented.length >= 2, "the queued frames did not paint");
  expect(presented).toEqual([
    { gen: 1, x: 4, y: 7 },
    { gen: 4, x: 4, y: 7 },
  ]);
  await settlePaintTimers();
  expect(presented).toHaveLength(2);
});

test("drag moves already queued paint once at the last point", async () => {
  const presented: Array<{ x: number; y: number }> = [];
  const painter = createGraphPainter(undefined, (_gen, x, y) => presented.push({ x: x[0], y: y[0] }));
  const channel = new MessageChannel();
  const simSide: SimScope = {
    postMessage() {},
    onmessage: null,
  };
  attachSim(simSide, {
    manual: true,
    afterChange(sim, why) {
      painter.note(sim, why);
    },
  });
  channel.port1.onmessage = (ev: MessageEvent<PaintToWorker | SimToWorker>) => {
    const data = ev.data;
    if (isPaintMessage(data)) {
      painter.handle(data);
      return;
    }
    simSide.onmessage?.call(simSide, ev as MessageEvent<SimToWorker>);
  };
  const send = (data: SimToWorker | PaintToWorker, transfer?: Transferable[]) => {
    if (transfer) channel.port2.postMessage(data, transfer);
    else channel.port2.postMessage(data);
  };
  painter.handle({ type: "canvas", canvas: fakeCanvas() as unknown as OffscreenCanvas });
  const x = Float64Array.of(0);
  const y = Float64Array.of(0);
  const vx = Float64Array.of(0);
  const vy = Float64Array.of(0);
  const ls = new Int32Array(0);
  const lt = new Int32Array(0);
  send(
    {
      type: "graph",
      gen: 1,
      ctrl: 1,
      run: true,
      ids: ["a"],
      ls,
      lt,
      x,
      y,
      vx,
      vy,
      rng: 1,
      alpha: 0,
      alphaTarget: 0,
      forces,
    },
    [x.buffer, y.buffer, vx.buffer, vy.buffer, ls.buffer, lt.buffer],
  );
  send({
    type: "picture",
    labels: ["A"],
    ls: new Int32Array(0),
    lt: new Int32Array(0),
    both: new Uint8Array(0),
    radius: Float64Array.of(8),
    colorOf: Int16Array.of(0),
    order: Int32Array.of(0),
  });
  send(frame(1, 1));
  await until(() => presented.length === 1, "the graph did not paint");

  send({ type: "pin", gen: 1, ctrl: 2, i: 0, x: 10, y: 12 });
  send({ type: "move", gen: 1, i: 0, x: 20, y: 22 });
  send({ type: "move", gen: 1, i: 0, x: 30, y: 32 });
  send({ type: "move", gen: 1, i: 0, x: 40, y: 44 });
  await until(() => presented.length >= 2, "the drag did not paint");
  expect(presented[presented.length - 1]).toEqual({ x: 40, y: 44 });
  await settlePaintTimers();
  expect(presented).toHaveLength(2);
});
