// The graph view: the vault's notes as nodes and their links as lines, laid
// out by the force simulation (sim.ts), drawn on one Canvas 2D element
// (draw.ts) through a pannable, zoomable camera (camera.ts), with Obsidian's
// settings panel floating in the corner (panel.ts). Used for the global
// graph in a tab and for the local graph (one note's neighbourhood) in a tab
// or the right sidebar. Drag empty space to pan, the wheel or a pinch to
// zoom around the pointer, drag a node to move it (its neighbours follow).
//
// Work is done only while something moves: the force simulation ticks on a
// worker (while it is still cooling). When the browser can hand the canvas
// to that worker, the worker draws the latest positions there too, links and
// nodes in one bitmap, so the UI thread does not stroke them. Otherwise the
// page draws each frame. Zoom and the hover fade still ease on the page.
// When all of that has settled no frame is requested at all, and a hidden
// graph (a background tab, a closed sidebar) pauses the worker until shown.
//
// The page never ticks, so a tick of any length (about 95 ms at 50,000 nodes)
// costs the page nothing. An update's rebuild is still sliced across frames.
//
// The webview's canvas is drawn on the CPU in WebKitGTK. While the graph
// moves, a canvas far too slow to draw at full resolution is drawn at one
// pixel per CSS pixel, then once more at full resolution when it comes to
// rest. While it settles on its own (nobody touching it) a slow canvas is
// drawn every other frame, leaving the rest of each frame to the editor.
// The graph follows the vault through the workspace's "links" and "files"
// changes (which come a moment after a save, never on a keystroke), and an
// update keeps every node that is still there where it is. A "links" change
// that changed no note this graph can show is skipped (`linksMatter`).

import { linkEntryOf } from "../links/linkDelta";
import { duration } from "../motion";
import { h } from "../shell/dom";
import type { OpenWhere } from "../tabs";
import type { Workspace } from "../workspace";
import { camera, easeZoom, fitAll, fitAround, hitTest, panBy, toWorld, wheelZoom } from "./camera";
import { drawOrder, type GraphModel, type GraphNode, localLinksMatter, neighbourSteps, nodeColor, nodeRadius, sameShape } from "./data";
import { type Colors, drawGraph, readGraphColors } from "./draw";
import { graphInput } from "./input";
import { createGraphPanel } from "./panel";
import { devBuildHold, devBuildHolding, devBuilt, devHold, devStats, noteSim, setProbe } from "./probe";
import { changedIn, DATA_KEYS, FORCE_KEYS, graphSettings, resetGraphSettings, setGraphSetting } from "./settings";
import { createSimClient, type PreparedGraph, type SimBox } from "./simClient";
import type { PaintFrame, PaintToWorker } from "./simPaint";
import type { SimToMain } from "./simPort";
import { type ColorRule, createGraphSource, type Facts } from "./source";
import type { GraphSettings } from "../settings/schema";
import { settings } from "../settings/store";

interface GraphHost {
  ws: Workspace;
  /** The local graph (one note's neighbourhood) rather than the whole vault. */
  local: boolean;
  /** The note a local graph is centred on. */
  file?(): string | null;
  /** Open a node's note (a click), in the tab, a new tab or to the right. */
  open(path: string, where: OpenWhere): void;
  /** A note that doesn't exist yet (an unresolved node): create and open it. */
  openMissing(name: string, where: OpenWhere): void;
  /** A tag node was clicked: search the vault for it. */
  searchTag(tag: string): void;
  /** Right-click on a note node. */
  menu(path: string, at: { x: number; y: number }): void;
  /** The panel starts closed whatever the settings say (the narrow sidebar). */
  panelClosed?: boolean;
}

export type GraphView = ReturnType<typeof createGraphView>;

const REFRESH_DELAY = 200;
/** Longest stretch of an update's rebuild in one task (ms). */
const SLICE_MS = 6;
/** A canvas slower than this (ms) to draw is drawn every other frame while it settles on its own. */
const SLOW_FRAME = 10;
/**
 * A frame that takes longer than this (ms) to draw at full resolution is
 * drawn at 1× while moving. Only then: WebKitGTK resamples a canvas whose
 * pixels don't match the screen's every time it composites the page, which
 * costs more than drawing (measured on a 2× screen with 1,011 nodes: pan
 * and wheel zoom at 1× had frames of 40–50 ms at p95, while full resolution
 * held 60 fps with 7–12 ms of drawing).
 */
const TOO_SLOW = 24;

/** When a key was last pressed outside a graph: graphs settling on their own wait for typing to pause. */
let lastKey = -Infinity;
const TYPING_PAUSE = 400;
window.addEventListener(
  "keydown",
  (e) => {
    if (!(e.target as Element | null)?.closest?.(".graph-view")) lastKey = performance.now();
  },
  true,
);

/** Where the global graph's nodes were, per vault, so reopening it starts from its settled layout. */
const layouts = new Map<string, Map<string, [number, number]>>();

export function createGraphView(host: GraphHost) {
  const { ws, local } = host;
  let canvas = h("canvas", { class: "graph-canvas" });
  let input!: ReturnType<typeof graphInput>;
  let active = false;
  let disposed = false;
  const hooks = {
    onPaint(ok: boolean) {
      if (!ok) usePageDrawing();
    },
    onPresented(gen: number, x: Float64Array, y: Float64Array) {
      notePresented(gen, x, y);
    },
  };
  const box = openSimWorker(hooks);
  // Transfer before getContext. A context already on the element cannot be moved.
  // If that transfer fails, or the worker cannot paint, the element is replaced:
  // a canvas that has given up control throws from getContext.
  let offscreen = false;
  let ctx: CanvasRenderingContext2D | null = null;
  /** The worker's drawable snapshot is older than `model`. */
  let pictureDirty = false;
  /** Last camera and hover snapshot posted to the worker. */
  let postedFrame = "";
  /** Bumps each time a camera snapshot is posted. The worker echoes the one it finished painting. */
  let paintGen = 0;
  interface HitSnap {
    gen: number;
    model: GraphModel;
    radius: Float64Array;
    cam: ReturnType<typeof camera>;
    sizeMult: number;
  }
  /** Model, positions and camera of the bitmap on screen. Hits use this while it is showing. */
  let presented: (HitSnap & { x: Float64Array; y: Float64Array }) | null = null;
  const pendingHits = new Map<number, HitSnap>();
  /** One camera frame is in the worker. A newer one waits here until that paint finishes. */
  let frameBusy = false;
  let frameGenInFlight = 0;
  let frameWaiting: { gen: number; msg: PaintFrame; snap: HitSnap } | null = null;
  if (box.started && canTransferCanvas(canvas)) {
    let handed = false;
    try {
      const off = canvas.transferControlToOffscreen();
      handed = true;
      offscreen = true;
      box.paint({ type: "canvas", canvas: off }, [off]);
    } catch (err) {
      console.error("graph canvas transfer", err);
      offscreen = false;
      if (handed) canvas = h("canvas", { class: "graph-canvas" });
    }
  }
  if (!offscreen) ctx = contextOf(canvas);
  let cfg: GraphSettings = graphSettings(local);
  const panel = createGraphPanel({
    local,
    get: () => cfg,
    set: (key, value) => {
      setGraphSetting(local, key, value);
    },
    reset: () => resetGraphSettings(local),
    animate: () => startTimelapse(),
  });
  if (host.panelClosed) {
    panel.el.classList.add("is-close");
    panel.shadow.hidden = true;
  }
  const el = h("div", { class: `graph-view${local ? " mod-local" : ""}` }, canvas, panel.shadow, panel.el);

  const sim = createSimClient(() => box);
  sim.onLost = () => usePageDrawing();
  sim.onSettle = () => rememberLayout();
  sim.onUpdate = () => {
    if (active && !disposed) invalidate();
  };
  if (import.meta.env.DEV) sim.onActivity = noteSim;
  let model: GraphModel = { nodes: [], links: [], index: new Map() };
  /** Per node: base radius, colour (index into `palette`), and alpha (unresolved nodes are fainter). */
  let radius = new Float64Array(0);
  let colorOf = new Int16Array(0);
  /** Neighbours of each node (CSR: `adj` from `adjStart[i]` to `adjStart[i + 1]`). */
  let adjStart = new Int32Array(1);
  let adj = new Int32Array(0);
  let palette: string[] = [];
  let paletteAlpha: number[] = [];
  let order = new Int32Array(0);
  /** The next install lays the graph out again even when its shape is the same (a timelapse). */
  let relayout = true;
  let built = false;
  /** Set when shown, if the model is stale or has never been built. One frame consumes it. */
  let showRebuild = false;
  let sentHover = Number.NaN;

  const cam = camera(cfg.scale);
  /** The screen's device pixels per CSS pixel. */
  let dpr = 1;
  /** The canvas's pixels per CSS pixel now: dpr, or 1 while moving if full resolution is slow. */
  let ratio = 1;
  /** How long the last full-resolution frame took to draw (ms). */
  let fullCost = 0;
  let lastCost = 0;
  /** The resolution used while moving when full resolution is slow (1, or lower if 1 is slow too). */
  let lowRatio = 1;
  let frameCount = 0;
  /** The local graph keeps its note in the middle until the view is panned or zoomed by hand. */
  let follow = local;
  /**
   * The global graph shows all of itself until it is panned, zoomed or a node is dragged, if no zoom is saved. At 1 a
   * large vault's opened on whatever lies in the middle of its layout, which can be a hole in it (S1208 TU).
   */
  let whole = !local && cfg.scale === 1;

  // Hover: the node, its neighbours (highlighted) and the fade (0 none, 1 full).
  let hovered = -1;
  let shownHover = -1;
  let hoverFade = 0;
  let highlighted = new Uint8Array(0);
  let focusId: string | null = null;

  let colors: Colors | null = null;
  let frame = 0;
  let lastFrame = 0;

  // Timelapse ("Animate"): notes appear one after another in order of their last change.
  let reveal: { order: string[]; shown: number; perFrame: number } | null = null;

  // ----- data -----

  const source = createGraphSource(ws, local);
  let refreshTimer = 0;
  let seq = 0;
  let stale = true;
  /** A rebuild is in flight (including the synchronous part of an async one). */
  let modelWait = false;
  /**
   * The sliced rebuild under way (its `seq`), from the links as they were when it started; 0
   * for none. Review 7: one cancelled by `scheduleRebuild` is no longer under way, and only a
   * build's own `seq` clears it, so an older one stopping never clears a newer one's.
   */
  let building = 0;
  /** A rebuild's new layout graph, held back by a test (dev only, `devHold`) until a later frame (`step`). */
  let waiting: Prepared | null = null;
  /**
   * Review 8: link changes made while the build under way runs, checked against its model
   * before it goes in, so changes it cannot show don't start it over. Null when it can't be
   * checked that way (a first build, the global graph, a build reading note text or showing a
   * timelapse): a link change then cancels it, as before.
   */
  let heldTouch: Set<string> | null = null;
  /** Whether `waiting` came from such a build (and was checked when it was done). */
  let waitingChecked = false;

  /**
   * Rebuild the model from the vault and options. Runs synchronously when
   * nothing has to be asked of the backend (no tags, no text search), so the
   * frame that asked for it already has its nodes.
   */
  /** Canvases are read beside the build, which draws what was last read of them: a changed link builds again. */
  let boardsBuilt = 0;
  const readBoards = () => void source.boards.refresh().then((version) => { if (version !== boardsBuilt && !disposed) scheduleRebuild(); });

  async function rebuild() {
    const mine = ++seq;
    stale = false;
    modelWait = true;
    try {
      // This rebuild starts from what is shown, so one still waiting is superseded.
      waiting = null;
      let facts: Facts | null = null;
      const asked = source.facts(cfg);
      if (asked) {
        facts = await asked;
        if (mine !== seq || disposed) return;
      }
      boardsBuilt = source.boards.version();
      readBoards();
      const started = performance.now();
      const center = local ? (host.file?.() ?? null) : null;
      const shown = reveal ? new Set(reveal.order.slice(0, reveal.shown)) : null;
      // A first build runs to the end now, so a new graph's first frame has its nodes. An
      // update of a graph already on screen runs in slices of at most SLICE_MS, a frame apart,
      // while the old one stays up (review 2): a 50k-note rebuild no longer takes one long task.
      // Review 3: so does preparing it for the screen (`prepare`); only `install` is left for
      // the last slice.
      const built_ = source.buildSteps(cfg, facts, center, shown);
      const steps = (function* () {
        const { model: next, groups } = yield* built_;
        return yield* prepare(next, groups);
      })();
      // The build reads the vault's links once, in its first step (`buildSteps`).
      const read = ws.vault.links;
      const checked = built && local && !reveal && !source.readsText(cfg);
      building = mine;
      heldTouch = checked ? new Set() : null;
      let step = steps.next();
      let slice = performance.now();
      let work = 0;
      let longest = 0;
      for (;;) {
        // Tests (dev only): held after its first step, and (review 8) after each later one.
        if (built && devBuildHold && devBuildHolding?.()) {
          await devBuildHold(mine);
          if (mine !== seq || disposed) return;
          slice = performance.now();
        }
        if (step.done) break;
        if (built && !reveal && performance.now() - slice > SLICE_MS) {
          longest = Math.max(longest, performance.now() - slice);
          work += performance.now() - slice;
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (mine !== seq || disposed) return;
          slice = performance.now();
        }
        step = steps.next();
      }
      if (mine !== seq || disposed) return;
      if (building === mine) {
        building = 0;
        const touched = heldTouch;
        heldTouch = null;
        // A link change made meanwhile that reaches this model's notes (by their old links or
        // their new ones): build again from the links as they now are.
        if (touched?.size && localLinksMatter(touched, step.value.next.index, false, cfg.hideUnresolved, (path) => linkEntryOf(ws.vault.links, path), (path) => linkEntryOf(read, path))) {
          source.forget();
          scheduleRebuild();
          return;
        }
      }
      const installing = performance.now();
      // The layout ticks on the worker, so the page never has a tick under way and a new
      // graph goes in now. Tests (dev only, `devHold`) can still hold it for the next frame.
      if (step.value.graph && devHold?.()) {
        waiting = step.value;
        waitingChecked = checked;
        invalidate();
      } else install(step.value);
      devBuilt?.(work + performance.now() - slice, performance.now() - started, Math.max(longest, performance.now() - slice), performance.now() - installing);
    } finally {
      if (mine === seq) modelWait = false;
    }
  }

  /** A model made ready for the screen by `prepare`, for `install`. */
  interface Prepared {
    next: GraphModel;
    groups: ColorRule[];
    radius: Float64Array<ArrayBuffer>;
    adjStart: Int32Array<ArrayBuffer>;
    adj: Int32Array<ArrayBuffer>;
    colorOf: Int16Array<ArrayBuffer>;
    order: Int32Array<ArrayBuffer>;
    /** The layout's new graph, when the nodes or links differ from the shown ones. */
    graph: PreparedGraph | null;
    known: number;
  }

  /**
   * Everything a new model needs on screen that does not depend on where the shown
   * nodes are now, in steps, without touching what is shown (review 3).
   */
  function* prepare(next: GraphModel, groups: ColorRule[]): Generator<void, Prepared> {
    const prev = model;
    const changed = relayout || !(yield* sameShape(prev, next));
    const n = next.nodes.length;
    const radius = new Float64Array(n);
    const colorOf = new Int16Array(n);
    // Each node's colour: its group's (the first that matches), else by kind (nodeColor).
    for (let i = 0; i < n; i++) {
      if ((i & 1023) === 1023) yield;
      radius[i] = nodeRadius(next.nodes[i].weight);
      colorOf[i] = nodeColor(next.nodes[i], groups);
    }
    const { start, adj } = yield* neighbourSteps(n, next.links); // for hover
    // Draw order: by colour, so each colour is one path (each colour's nodes in index order,
    // as the stable sort by colour this replaces gave).
    const order = drawOrder(colorOf);
    let graph: PreparedGraph | null = null;
    let known = 0;
    if (changed) {
      const saved = !local ? layouts.get(ws.vault.path) : undefined;
      const shown = sim.x.length;
      graph = yield* sim.prepareGraph(
        next.nodes.map((node) => node.id),
        next.links,
        (id) => {
          const i = prev.index.get(id);
          if (i !== undefined && i < shown) {
            known++;
            return i;
          }
          const p = saved?.get(id);
          if (p) known++;
          return p ? [p[0], p[1], 0, 0] : undefined;
        },
      );
    }
    return { next, groups, radius, adjStart: start, adj, colorOf, order, graph, known };
  }

  /** Show a prepared model. The layout's nodes keep their current places. */
  function install(p: Prepared) {
    const { next, groups, graph } = p;
    model = next;
    const n = next.nodes.length;
    radius = p.radius;
    adjStart = p.adjStart;
    adj = p.adj;
    highlighted = new Uint8Array(n);
    applyPalette(groups);
    colorOf = p.colorOf;
    order = p.order;
    if (graph) {
      relayout = false;
      // A first build from scratch starts hot; one that mostly knows where
      // things are (a reopened graph, an edit) only warms up a little. The heat
      // goes to the worker with the graph, so it never ticks the new graph at the wrong alpha.
      sim.installGraph(graph, (layout) => {
        if (!built) layout.alpha = n && p.known / n > 0.9 ? 0.3 : 1;
        else layout.reheat(reveal ? 0.5 : 0.3);
      });
      hovered = shownHover = -1;
      holdDrag(next);
    }
    built = true;
    // The snapshot is posted on the following frame. This frame already spent
    // its budget placing the nodes; posting every label here too can miss a vsync.
    if (offscreen) pictureDirty = true;
    invalidate();
  }

  function applyPalette(groups: ColorRule[]) {
    const c = colors ?? readColors();
    palette = [c.node, c.unresolved, c.tag, c.attachment, ...groups.map((g) => `#${g.rgb.toString(16).padStart(6, "0")}`)];
    paletteAlpha = [1, 0.5, 1, 1, ...groups.map(() => 1)];
  }


  function readColors(): Colors {
    const read = readGraphColors(el);
    // Not in the document yet: nothing resolves, so read again next time.
    if (!read.node) return read;
    colors = read;
    if (palette.length) palette.splice(0, 4, read.node, read.unresolved, read.tag, read.attachment);
    return read;
  }

  function scheduleRebuild(delay = REFRESH_DELAY) {
    stale = true;
    // A model still waiting to go in is older than what asked for this rebuild: drop it, and
    // the shown one stays up until the rebuild is done (review 5). So is one still being built
    // (review 6): it stops at its next slice instead of going in, and (review 7) no longer
    // counts as under way for `linksMatter`. A first build still finishes, so a new graph is
    // never left empty.
    waiting = null;
    if (built) {
      seq++;
      building = 0;
      heldTouch = null;
      // The cancelled rebuild returns without clearing it (its `seq` is old), so a frame
      // that shows the graph again must not wait on it.
      modelWait = false;
    }
    clearTimeout(refreshTimer);
    if (active) refreshTimer = window.setTimeout(() => void rebuild(), delay);
  }

  // ----- frames -----

  function invalidate() {
    if (!frame && active && !disposed) frame = requestAnimationFrame(step);
  }

  let typingWait = 0;
  let drawnModel: GraphModel | null = null;
  function step(now: number) {
    const started = performance.now();
    frame = 0;
    // Opening the graph used to build the model inside the key handler, and
    // that task straddled a vsync. Build it at the start of this frame
    // instead, and post the drawable snapshot on the frame after that.
    // A hidden edit only sets `stale`. Showing again rebuilds on this frame,
    // once. A rebuild already in flight is left to finish; a failed one is
    // not retried on every following frame.
    const wantModel = showRebuild && !modelWait;
    if (wantModel) {
      showRebuild = false;
      void rebuild().catch((err) => console.error("graph rebuild", err));
    }
    if (wantModel && offscreen && built && !stale) {
      devStats?.(performance.now() - started, model.nodes.length, !sim.settled);
      return;
    }
    // Nobody is touching the graph and someone is typing: let the editor have
    // the frames, and carry on settling once the typing pauses. (A graph
    // whose nodes aren't on screen yet is drawn first, one held back by a
    // test included.)
    if (!input.drag && !input.panning && cam.zoomAt === null && drawnModel === model && !waiting && started - lastKey < TYPING_PAUSE) {
      lastFrame = 0;
      sim.pause();
      clearTimeout(typingWait);
      typingWait = window.setTimeout(() => {
        if (!disposed && active && performance.now() - lastKey >= TYPING_PAUSE) sim.resume();
        invalidate();
      }, TYPING_PAUSE - (started - lastKey) + 10);
      return;
    }
    const dt = lastFrame ? Math.min(64, now - lastFrame) : 16;
    lastFrame = now;
    let more = false;
    if (reveal) more = advanceTimelapse() || more;
    // The worker ticks on its own. Keep drawing until it cools.
    if (!sim.settled) more = true;
    // A new graph held back by a test (dev only, `devHold`) goes in once it is let go.
    // The page never ticks, so nothing else holds one back.
    if (waiting && !devHold?.()) {
      const p = waiting;
      waiting = null;
      install(p);
      more = true;
    } else if (waiting) more = true;
    // Zoom eases to its target around the point it was aimed at.
    if (cam.scale !== cam.target) {
      easeZoom(cam, dt, duration("fast") <= 0);
      more = true;
    }
    // Hover highlight fades in and out (instant with reduced motion).
    const want = hovered >= 0 ? 1 : 0;
    if (hoverFade !== want) {
      const ms = duration("moderate");
      hoverFade = ms <= 0 ? want : Math.max(0, Math.min(1, hoverFade + (want ? 1 : -1) * (dt / ms)));
      more = true;
    }
    if (hoverFade === 0 && hovered < 0) shownHover = -1;
    if (follow) followFocus();
    if (whole && cam.width && cam.height) fitAll(cam, sim.x, sim.y, model.nodes.length, cfg.scale);
    // Nodes may have moved under a still pointer. Hover indices have to match
    // the model the next paint will draw; a click still uses the picture on screen.
    const { pointer } = input;
    if (pointer && !input.drag && !input.panning && more && shownHit().model === model) setHover(nodeAt(pointer.x, pointer.y));
    // Settling on its own with a slow canvas: draw every other frame.
    const touched = !!input.drag?.moved || input.panning || cam.zoomAt !== null || hoverFade !== want;
    if (!more || touched || lastCost < SLOW_FRAME || ++frameCount % 2 === 0) {
      const moving = more || touched;
      // WebKitGTK may not show a frame drawn right after the canvas was
      // resized until something else repaints: draw the next one too.
      if (setRatio(moving && fullCost > TOO_SLOW ? Math.min(dpr, lowRatio) : dpr)) more = true;
      const t = performance.now();
      draw();
      lastCost = performance.now() - t;
      if (ratio === dpr) fullCost = lastCost;
      // Still slow at the lower resolution: go lower (to half), and back up when there is room.
      else if (lastCost > SLOW_FRAME * 1.2) lowRatio = Math.max(0.5, lowRatio * 0.85);
      else if (lastCost < SLOW_FRAME / 2) lowRatio = Math.min(1, lowRatio / 0.85);
    }
    if (more) invalidate();
    else lastFrame = 0;
    devStats?.(performance.now() - started, model.nodes.length, more);
  }

  /**
   * The local graph, until it is panned or zoomed by hand: its note in the
   * middle, zoomed out (never in past the saved zoom) so the whole
   * neighbourhood fits, which matters in the narrow sidebar.
   */
  function followFocus() {
    const f = focusId === null ? undefined : model.index.get(focusId);
    if (f !== undefined && cam.width && cam.height) fitAround(cam, sim.x, sim.y, model.nodes.length, f, cfg.scale);
  }

  function rememberLayout() {
    if (local || !ws.vault.path) return;
    const map = new Map<string, [number, number]>();
    model.nodes.forEach((n, i) => map.set(n.id, [sim.x[i], sim.y[i]]));
    layouts.set(ws.vault.path, map);
  }

  // ----- drawing -----

  function draw() {
    if (!cam.width || !cam.height) return;
    const c = colors ?? readColors();
    drawnModel = model;
    if (offscreen) {
      publish(c);
      return;
    }
    if (!ctx) return;
    drawGraph(ctx, {
      width: cam.width,
      height: cam.height,
      ratio,
      background: getBackground(),
      colors: c,
      cfg,
      model,
      x: sim.x,
      y: sim.y,
      radius,
      colorOf,
      order,
      palette,
      paletteAlpha,
      highlighted,
      scale: cam.scale,
      offX: cam.offX,
      offY: cam.offY,
      hover: shownHover,
      fade: hoverFade,
      focus: focusId === null ? -1 : (model.index.get(focusId) ?? -1),
      follow,
    });
  }

  /** Send the worker a new snapshot of what to draw. Positions stay on the worker. */
  function postPicture() {
    pictureDirty = false;
    sentHover = Number.NaN;
    postedFrame = "";
    const labels = new Array<string>(model.nodes.length);
    for (let i = 0; i < model.nodes.length; i++) labels[i] = model.nodes[i].label;
    const m = model.links.length;
    const ls = new Int32Array(m);
    const lt = new Int32Array(m);
    const both = new Uint8Array(m);
    for (let i = 0; i < m; i++) {
      ls[i] = model.links[i].source;
      lt[i] = model.links[i].target;
      both[i] = model.links[i].both ? 1 : 0;
    }
    const radiusCopy = radius.slice();
    const colorCopy = colorOf.slice();
    const orderCopy = order.slice();
    box.paint(
      { type: "picture", labels, ls, lt, both, radius: radiusCopy, colorOf: colorCopy, order: orderCopy },
      [ls.buffer, lt.buffer, both.buffer, radiusCopy.buffer, colorCopy.buffer, orderCopy.buffer],
    );
  }

  function publish(c: Colors) {
    const newPicture = pictureDirty;
    if (newPicture) postPicture();
    const focus = focusId === null ? -1 : (model.index.get(focusId) ?? -1);
    const bg = getBackground();
    const stamp = [
      cam.width,
      cam.height,
      ratio,
      cam.scale,
      cam.offX,
      cam.offY,
      shownHover,
      hoverFade,
      focus,
      follow ? 1 : 0,
      bg,
      c.line,
      c.node,
      c.text,
      c.font,
      c.highlight,
      c.lineHighlight,
      c.focused,
      c.arrow,
      palette.join("\0"),
      paletteAlpha.join("\0"),
      cfg.showArrow ? 1 : 0,
      cfg.textFadeMultiplier,
      cfg.nodeSizeMultiplier,
      cfg.lineSizeMultiplier,
    ].join("|");
    const hoverChanged = shownHover !== sentHover;
    if (stamp === postedFrame && !hoverChanged) return;
    postedFrame = stamp;
    const gen = ++paintGen;
    const snap: HitSnap = {
      gen,
      model,
      radius,
      cam: { width: cam.width, height: cam.height, scale: cam.scale, target: cam.scale, offX: cam.offX, offY: cam.offY, zoomAt: null },
      sizeMult: cfg.nodeSizeMultiplier,
    };
    const msg: PaintFrame = {
      type: "frame",
      gen,
      width: cam.width,
      height: cam.height,
      ratio,
      background: bg,
      colors: c,
      cfg,
      palette,
      paletteAlpha,
      scale: cam.scale,
      offX: cam.offX,
      offY: cam.offY,
      hover: shownHover,
      fade: hoverFade,
      focus,
      follow,
    };
    if (hoverChanged) {
      msg.highlighted = highlighted;
      sentHover = shownHover;
    }
    // A new picture has to go with its camera. Other frames wait: the worker
    // is already painting, and a slow paint must not queue every superseded one.
    if (frameBusy && !newPicture) {
      if (frameWaiting) pendingHits.delete(frameWaiting.gen);
      frameWaiting = { gen, msg, snap };
      pendingHits.set(gen, snap);
      return;
    }
    if (frameWaiting) pendingHits.delete(frameWaiting.gen);
    frameWaiting = null;
    frameBusy = true;
    frameGenInFlight = gen;
    pendingHits.set(gen, snap);
    box.paint(msg);
  }

  function releaseCamera() {
    frameBusy = false;
    frameGenInFlight = 0;
    const next = frameWaiting;
    frameWaiting = null;
    if (!next || !pendingHits.has(next.gen)) return;
    frameBusy = true;
    frameGenInFlight = next.gen;
    box.paint(next.msg);
  }

  let background = "";
  const getBackground = () => background || (el.isConnected ? (background = getComputedStyle(el).backgroundColor) : "#fff");

  // ----- hit testing and hover -----

  /** The picture on screen while the worker is drawing, otherwise the page's live graph. */
  function shownHit() {
    if (offscreen && presented) return presented;
    return { model, x: sim.x, y: sim.y, radius, cam, sizeMult: cfg.nodeSizeMultiplier };
  }

  function notePresented(gen: number, x: Float64Array, y: Float64Array) {
    const arrived = gen === frameGenInFlight;
    if (presented && presented.gen === gen) {
      presented = { ...presented, x, y };
    } else {
      const snap = pendingHits.get(gen);
      if (!snap) {
        if (arrived) releaseCamera();
        sim.painted();
        return;
      }
      presented = { ...snap, x, y };
      for (const key of [...pendingHits.keys()]) if (key <= gen) pendingHits.delete(key);
      if (frameWaiting && !pendingHits.has(frameWaiting.gen)) frameWaiting = null;
    }
    if (arrived) releaseCamera();
    sim.painted();
  }

  /** The node under a point (canvas pixels), or -1. Matches the last painted frame. */
  const nodeAt = (px: number, py: number) => {
    const hit = shownHit();
    return hitTest(hit.cam, px, py, hit.x, hit.y, hit.radius, hit.sizeMult);
  };

  /** A hit index from the picture, as an index of the live model, or -1. */
  function shownIndex(i: number): number {
    if (i < 0) return -1;
    const hit = shownHit();
    if (hit.model === model) return i < model.nodes.length ? i : -1;
    const id = hit.model.nodes[i]?.id;
    if (!id) return -1;
    const live = model.index.get(id);
    return live === undefined ? -1 : live;
  }

  function setHover(i: number) {
    const live = shownIndex(i);
    if (live === hovered) return;
    hovered = live;
    if (live >= 0) {
      shownHover = live;
      highlighted.fill(0);
      highlighted[live] = 1;
      for (let k = adjStart[live]; k < adjStart[live + 1]; k++) highlighted[adj[k]] = 1;
      const node = model.nodes[live];
      canvas.title = node?.path ?? node?.label ?? "";
    } else canvas.removeAttribute("title");
    invalidate();
  }

  /** The pressed note's index now, or -1 when a filter has dropped it. */
  function dragIndex(id: string): number {
    const i = model.index.get(id);
    return i === undefined ? -1 : i;
  }

  /**
   * `setGraph` dropped every pin. Put the pressed note back at its new index,
   * or end the gesture when the note is gone so release cannot unpin a stale one.
   */
  function holdDrag(next: GraphModel) {
    const dragging = input.drag;
    if (!dragging) return;
    const i = next.index.get(dragging.id);
    if (i === undefined) {
      input.cancel();
      return;
    }
    if (!dragging.moved) return;
    const p = input.pointer;
    const [wx, wy] = p ? toWorld(cam, p.x, p.y) : [sim.x[i], sim.y[i]];
    sim.pin(i, wx, wy);
  }

  // ----- pointer -----

  input = graphInput(canvas, {
    nodeAt,
    nodeId(i) {
      const node = shownHit().model.nodes[i];
      return node?.id ?? "";
    },
    hover: setHover,
    dragNode(id, x, y, first) {
      const i = dragIndex(id);
      if (i < 0) {
        input.cancel();
        return;
      }
      whole = false;
      const [wx, wy] = toWorld(cam, x, y);
      if (first) sim.pin(i, wx, wy);
      else sim.move(i, wx, wy);
      invalidate();
    },
    dropNode(id) {
      const i = dragIndex(id);
      if (i < 0) return;
      sim.unpin(i);
      invalidate();
    },
    click(id, where) {
      const i = dragIndex(id);
      if (i < 0) return;
      openNode(model.nodes[i], where);
    },
    panStart() {
      follow = whole = false;
      el.classList.add("is-panning");
    },
    panBy(dx, dy) {
      panBy(cam, dx, dy);
      invalidate();
    },
    panEnd() {
      el.classList.remove("is-panning");
      invalidate(); // the last frame at full resolution
    },
    wheel(x, y, e) {
      follow = whole = false;
      wheelZoom(cam, x, y, e);
      saveScale();
      invalidate();
    },
    menu(i, at) {
      const node = shownHit().model.nodes[i];
      if (node?.path && node.kind === "note") host.menu(node.path, at);
    },
  });

  function openNode(node: GraphNode | undefined, where: OpenWhere) {
    if (!node) return;
    if (node.kind === "tag") host.searchTag(node.label);
    else if (node.kind === "unresolved") host.openMissing(node.label, where);
    else if (node.path) host.open(node.path, where);
  }

  let scaleTimer = 0;
  const saveScale = () => {
    clearTimeout(scaleTimer);
    scaleTimer = window.setTimeout(() => setGraphSetting(local, "scale", Math.round(cam.target * 1e4) / 1e4), 500);
  };

  // ----- timelapse -----

  function startTimelapse() {
    const mtime = new Map(ws.vault.files.map((f) => [f.path, f.mtime_ms]));
    const paths = ws.vault.files.filter((f) => !f.is_dir).map((f) => f.path);
    paths.sort((a, b) => (mtime.get(a) ?? 0) - (mtime.get(b) ?? 0) || a.localeCompare(b));
    reveal = { order: paths, shown: 0, perFrame: Math.max(1, Math.ceil(paths.length / 240)) };
    relayout = true;
    sim.setAlpha(1);
    invalidate();
  }

  /** Show the next few notes; false once all are shown. */
  function advanceTimelapse(): boolean {
    if (!reveal) return false;
    reveal.shown += reveal.perFrame;
    const done = reveal.shown >= reveal.order.length;
    void rebuild();
    if (done) reveal = null;
    return !done;
  }

  // ----- size, theme, settings -----

  const resize = new ResizeObserver(() => measure());
  function measure() {
    // Whole CSS pixels (a pane can be 377.5px wide): see setRatio.
    const box = el.getBoundingClientRect();
    const w = Math.floor(box.width);
    const hgt = Math.floor(box.height);
    const device = window.devicePixelRatio || 1;
    if (w === cam.width && hgt === cam.height && device === dpr) return;
    cam.width = w;
    cam.height = hgt;
    dpr = device;
    setRatio(dpr, true);
    // Resizing clears the canvas: draw now, before the frame is painted, and
    // once more next frame (see step). A graph that is not built yet has
    // nothing to draw; the frame that builds it paints.
    if (built || !offscreen) draw();
    invalidate();
  }

  /**
   * Size the canvas for `r` canvas pixels per CSS pixel. The element gets a
   * whole number of CSS pixels and exactly the canvas's pixels' worth, not
   * "100%": in a pane 377.5px wide, WebKitGTK composites a 755px canvas into
   * a 378px (756 device pixel) layer, resampling it every time anything on
   * the page is painted (measured: the editor's frames in the next pane took
   * 47ms instead of 19ms, and 85ms with a wider pane). The background shows
   * in the sub-pixel strip left over.
   */
  function setRatio(r: number, force = false): boolean {
    if (r === ratio && !force) return false;
    ratio = r;
    const w = Math.max(1, Math.round(cam.width * r));
    const hgt = Math.max(1, Math.round(cam.height * r));
    // A transferred canvas throws if the page sets its bitmap size. The worker
    // sets that from the frame message; the element only keeps the CSS size.
    if (!offscreen) {
      canvas.width = w;
      canvas.height = hgt;
    }
    canvas.style.width = `${w / r}px`;
    canvas.style.height = `${hgt / r}px`;
    return true;
  }

  // The scheme or accent changed (classes and variables on <html>): read the colours again.
  const themeWatch = new MutationObserver(() => {
    panel.restyle();
    colors = null;
    background = "";
    readColors();
    invalidate();
  });
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
  themeWatch.observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });

  let excluded = ws.vault.isExcluded;
  const offSettings = settings.on((file) => {
    // Settings → Files and links → Excluded files: those notes leave the graph
    // (checked once the app has applied the change, whichever listener runs first).
    if (file === "app.json" || file === null) {
      queueMicrotask(() => {
        if (ws.vault.isExcluded === excluded || disposed) return;
        excluded = ws.vault.isExcluded;
        scheduleRebuild(0);
      });
    }
    if (file !== "graph.json" && file !== null) return;
    const before = cfg;
    cfg = graphSettings(local);
    panel.sync();
    applyForces();
    if (changedIn(before, cfg, FORCE_KEYS)) {
      sim.reheat(0.3);
      sim.setAlphaTarget(0);
    }
    if (changedIn(before, cfg, DATA_KEYS)) {
      void rebuild();
    }
    invalidate();
  });

  function applyForces() {
    sim.setForces({ center: cfg.centerStrength, repel: cfg.repelStrength, link: cfg.linkStrength, distance: cfg.linkDistance });
  }
  applyForces();

  /** Whether a link refresh that changed `touched` notes' entries can change this graph (`localLinksMatter`). */
  function linksMatter(touched: ReadonlySet<string> | null): boolean {
    // A rebuild in flight read older links than these: judge nothing against the old model.
    // Nor while a rebuilt model waits to go in (review 5): it was built from links before these,
    // and the shown model says nothing about the notes it adds.
    // Review 8: a model that was checked when its build was done is judged instead of the shown
    // one, since it is what goes in.
    if (building !== 0 || (waiting && !waitingChecked)) return true;
    const { links, linkPrev } = ws.vault;
    return localLinksMatter(
      touched,
      local ? (waiting?.next ?? model).index : null,
      source.readsText(cfg),
      cfg.hideUnresolved,
      (path) => linkEntryOf(links, path),
      (path) => linkEntryOf(linkPrev, path),
    );
  }

  // The vault changed (a moment after a save, never on a keystroke): update in place.
  const onChange = (change: string) => {
    if (disposed) return;
    if (change === "links") {
      readBoards();
      const touched = ws.vault.linkTouch;
      if (building !== 0 && heldTouch && touched) {
        // Review 8: checked against the build under way's model when it is done (`rebuild`).
        for (const path of touched) heldTouch.add(path);
        return;
      }
      if (!linksMatter(touched)) return;
    }
    if (change === "links" || change === "files") {
      source.forget();
      scheduleRebuild();
    } else if (change === "doc") {
      // A later rebuild flushes this edit before reusing saved-query results.
      source.forget();
    } else if (change === "show") {
      const path = ws.active.path;
      if (!local && path && path !== focusId) {
        focusId = path;
        invalidate();
      }
    }
  };
  const offWorkspace = ws.on(onChange);
  // The current note: the local graph's middle, or the note last shown in the global graph's place.
  focusId = local ? (host.file?.() ?? null) : (ws.active.path ?? ws.recent[0] ?? null);

  /** The worker could not paint. A transferred canvas cannot be used here, so it is replaced. */
  function usePageDrawing() {
    if (disposed) return;
    if (!offscreen && ctx) return;
    if (offscreen) {
      const next = h("canvas", { class: "graph-canvas" });
      canvas.replaceWith(next);
      canvas = next;
      input?.retarget(next);
      offscreen = false;
      pictureDirty = false;
      postedFrame = "";
    }
    ctx = contextOf(canvas);
    // The replacement is a fresh element: 300×150 and no CSS size. measure()
    // will not run again when the pane size is unchanged, and setRatio()
    // skips when the ratio is unchanged, so the next frame would clip.
    presented = null;
    pendingHits.clear();
    frameBusy = false;
    frameGenInFlight = 0;
    frameWaiting = null;
    sim.painted();
    setRatio(ratio, true);
    if (active) {
      setProbe(canvas, cam, () => ({ model, x: sim.x, y: sim.y }), nodeAt);
      invalidate();
    }
  }

  return {
    el,
    /** Shown or hidden: a hidden graph does no work at all. */
    setActive(next: boolean) {
      if (next === active || disposed) return;
      active = next;
      if (!active) {
        sim.pause();
        cancelAnimationFrame(frame);
        frame = 0;
        lastFrame = 0;
        clearTimeout(refreshTimer);
        resize.disconnect();
        return;
      }
      setProbe(canvas, cam, () => ({ model, x: sim.x, y: sim.y }), nodeAt);
      resize.observe(el);
      colors = null;
      background = "";
      measure();
      // The model is built on the next frame (see step), not in this turn.
      // A key handler that built it here straddled a vsync. A stale graph
      // (edited while hidden, or never built) is rebuilt on that same frame.
      // resume() before that build only records that the worker should run;
      // the graph message then carries run: true. A key that just landed
      // leaves it paused.
      if (stale || !built) showRebuild = true;
      invalidate();
      if (performance.now() - lastKey >= TYPING_PAUSE) sim.resume();
    },
    /** The local graph's note changed. */
    refresh() {
      if (local) {
        focusId = host.file?.() ?? null;
        follow = true;
      }
      clearTimeout(refreshTimer);
      if (active) void rebuild();
      else stale = true;
    },
    dispose() {
      disposed = true;
      active = false;
      rememberLayout();
      sim.dispose();
      cancelAnimationFrame(frame);
      clearTimeout(refreshTimer);
      clearTimeout(scaleTimer);
      clearTimeout(typingWait);
      resize.disconnect();
      themeWatch.disconnect();
      offSettings();
      offWorkspace();
      el.remove();
    },
  };
}

/**
 * The simulation's module worker. It lives here, not in the client, so the
 * test runner never constructs a Worker (Vite only bundles this URL when the
 * graph view itself loads). Same origin, so the CSP `worker-src 'self'`
 * allows it. No blob URL and no network.
 */
function contextOf(surface: HTMLCanvasElement): CanvasRenderingContext2D | null {
  try {
    return surface.getContext("2d", { alpha: false });
  } catch {
    try {
      return surface.getContext("2d");
    } catch {
      return null;
    }
  }
}

function canTransferCanvas(canvas: HTMLCanvasElement): boolean {
  if (typeof canvas.transferControlToOffscreen !== "function" || typeof OffscreenCanvas === "undefined") return false;
  try {
    return new OffscreenCanvas(1, 1).getContext("2d") !== null;
  } catch {
    return false;
  }
}

interface WorkerBox extends SimBox {
  paint(data: PaintToWorker, transfer?: Transferable[]): void;
  /** False when `new Worker` threw. The view then ticks on the page. */
  readonly started: boolean;
}

function failedWorker(err: unknown): WorkerBox {
  let failure: ((err: unknown) => void) | null = null;
  let noted = false;
  return {
    started: false,
    post() {},
    paint() {
      throw err instanceof Error ? err : new Error("graph worker failed");
    },
    close() {},
    onmessage: null,
    get onfailure() {
      return failure;
    },
    set onfailure(fn) {
      failure = fn;
      if (fn && !noted) {
        noted = true;
        queueMicrotask(() => fn(err));
      }
    },
  };
}

function openSimWorker(hooks: {
  onPaint(ok: boolean): void;
  onPresented(gen: number, x: Float64Array, y: Float64Array): void;
}): WorkerBox {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./simWorker.ts", import.meta.url), { type: "module" });
  } catch (err) {
    return failedWorker(err);
  }
  let handler: ((data: SimToMain) => void) | null = null;
  let failure: ((err: unknown) => void) | null = null;
  let failed = false;
  const fail = (err: unknown) => {
    if (failed) return;
    failed = true;
    failure?.(err);
  };
  worker.onmessage = (event: MessageEvent<SimToMain | { type: "fills"; fills: string[] }>) => {
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if ("type" in data && data.type === "fills" && import.meta.env.DEV) {
      (window as unknown as { __graphPaintColors?: string[] }).__graphPaintColors = data.fills;
      return;
    }
    if ("type" in data && data.type === "paint") {
      hooks.onPaint(data.ok === true);
      return;
    }
    if ("type" in data && data.type === "presented") {
      hooks.onPresented(data.gen, data.x, data.y);
      return;
    }
    if ("type" in data && data.type === "ready") return;
    handler?.(data as SimToMain);
  };
  worker.onerror = (event) => {
    console.error(event.message);
    fail(event.error ?? event.message ?? "graph worker failed");
  };
  const send = (data: unknown, transfer?: Transferable[]) => {
    if (transfer) worker.postMessage(data, transfer);
    else worker.postMessage(data);
  };
  return {
    started: true,
    post(data, transfer) {
      try {
        send(data, transfer);
      } catch (err) {
        fail(err);
      }
    },
    paint(data, transfer) {
      // A throw here is a transfer failure. The worker itself may still be alive,
      // so this does not count as the worker dying; the view replaces the canvas.
      send(data, transfer);
    },
    close() {
      worker.terminate();
    },
    get onmessage() {
      return handler;
    },
    set onmessage(fn: ((data: SimToMain) => void) | null) {
      handler = fn;
    },
    get onfailure() {
      return failure;
    },
    set onfailure(fn: ((err: unknown) => void) | null) {
      failure = fn;
    },
  };
}
