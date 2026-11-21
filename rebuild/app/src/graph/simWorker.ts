// Module worker for the graph's force simulation, and for drawing when the
// page transfers its canvas. Built by Vite from this file (same origin, no
// network) and allowed by the CSP worker-src 'self'.

import { createGraphPainter, isPaintMessage, type PaintToWorker } from "./simPaint";
import { attachSim, type SimScope, type SimToMain, type SimToWorker } from "./simPort";

const painter = createGraphPainter(
  (fills) => {
    if (!import.meta.env.DEV) return;
    (self as unknown as SimScope).postMessage({ type: "fills", fills } as unknown as SimToMain, []);
  },
  (gen, x, y) => {
    (self as unknown as SimScope).postMessage({ type: "presented", gen, x, y }, [x.buffer, y.buffer]);
  },
);
const simSide: SimScope = {
  postMessage(message, transfer) {
    (self as unknown as SimScope).postMessage(message, transfer);
  },
  onmessage: null,
};
attachSim(simSide, {
  afterChange(sim, why) {
    painter.note(sim, why);
  },
});

const scope = self as unknown as {
  onmessage: ((this: unknown, ev: MessageEvent<PaintToWorker | SimToWorker>) => void) | null;
};
scope.onmessage = (ev) => {
  const data = ev.data;
  if (isPaintMessage(data)) {
    painter.handle(data);
    if (data.type === "canvas") {
      (self as unknown as SimScope).postMessage({ type: "paint", ok: painter.ok }, []);
    }
    return;
  }
  simSide.onmessage?.call(simSide, ev as MessageEvent<SimToWorker>);
};

(self as unknown as SimScope).postMessage({ type: "ready" }, []);
