// Drawing tab. A pan or zoom writes the world transform and, when the
// drawing has a grid, that grid's background size and position. The SVG sits
// in scene coordinates (placed at its viewBox corner, overflow visible), so
// an edit that grows the drawing needs no new viewBox. Opening or a theme
// change paints the whole drawing; an edit repaints only the elements it
// touched. Edits save through write_note after a short pause, like a canvas.

import { api } from "../api";
import { drawingViewports } from "../canvas/viewports";
import { deliverForeignChange } from "../vaultRoot";
import { editsFrozen } from "../editGate";
import type { SurfaceChange } from "../links/surface";
import { dragPointer, h, keyButton } from "../shell/dom";
import { icon } from "../shell/icons";
import type { Tab } from "../tabs";
import type { Workspace } from "../workspace";
import { drawingEditor } from "./editor";
import { attachDrawing, trackDrawing } from "./pending";
import { openDrawingImages, renderDrawing, type DrawingPicture } from "./render";
import { findElement, parseScene, serializeScene, type Point, type Scene } from "./scene";

let prefixes = 0;
const MIN_SCALE = 1 / 64;
const MAX_SCALE = 16;
const HEAVY_TEXT = 80_000;
const BULK = 150;
/** The width the style panel takes at the left, and the height the toolbar takes at the top (drawing.css). */
const PANEL_ROOM = 228;
const TOOLBAR_ROOM = 48;
/** The same where the toolbar takes more rows. */
const toolbarRoom = (width: number) => (width <= 349 ? 120 : width <= 455 ? 88 : TOOLBAR_ROOM);
const clampScale = (scale: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

export function createDrawingView(ws: Workspace, path: string, tab: Tab) {
  const prefix = `dw${++prefixes}`;
  const world = h("div", { class: "drawing-world" });
  const message = h("div", { class: "drawing-message" });
  message.hidden = true;
  const controls = h("div", { class: "drawing-controls" });
  const zoom = h("div", { class: "drawing-control-group" });
  const el = h("div", { class: "view-content drawing-view", tabindex: "0", "aria-label": "Drawing" }, world, message, controls);
  controls.append(zoom);

  let viewW = 0, viewH = 0, gridStep = 0;
  let state = drawingViewports.get(tab);
  if (state && state.path !== path) state = undefined;
  let viewBox: DrawingPicture["viewBox"] | null = null;
  let emptyScene = false;
  let images: ReturnType<typeof openDrawingImages> | null = null;
  let scene: Scene | null = null;
  let painting = false;
  let textSeen = "";
  let darkSeen = false;
  let loadGen = 0;
  let chunkGen = 0;
  let parseTimer = 0;
  let chunkTimer = 0;
  let gone = false;
  let patches = 0;
  // Texts this tab wrote lately: a watcher event that reads one back is our own save.
  const ours: string[] = [];
  const patchDefs = new Map<string, Element>();
  let space = false;
  let cancelDrag: (() => void) | undefined;
  const theme = new MutationObserver(() => {
    const dark = document.documentElement.classList.contains("theme-dark");
    if (dark === darkSeen || !textSeen) return;
    darkSeen = dark;
    chunkGen++;
    clearTimeout(parseTimer);
    parseTimer = window.setTimeout(() => { if (scene) paint(scene, dark); else mount(textSeen, dark); }, 0);
  });

  const svgOf = () => world.firstElementChild instanceof SVGSVGElement ? world.firstElementChild : null;

  // While the drawing pans or zooms it is one layer, so a frame only moves it. At rest it is not: an
  // engine that rasters a layer once and scales the bitmap (WebKitGTK does) blurs it zoomed in.
  let rest = 0;
  function moving() {
    if (!rest) world.classList.add("is-moving");
    clearTimeout(rest);
    rest = window.setTimeout(() => { rest = 0; world.classList.remove("is-moving"); }, 120);
  }

  function draw() {
    if (!state || !viewW || !viewH) return;
    const x = viewW / 2 - state.cx * state.scale;
    const y = viewH / 2 - state.cy * state.scale;
    world.style.transform = `translate(${x}px, ${y}px) scale(${state.scale})`;
    drawingViewports.set(tab, state);
    editor.viewChanged();
    if (!gridStep) return;
    let grid = gridStep * state.scale;
    while (grid < 10) grid *= 2;
    el.style.backgroundSize = `${grid}px ${grid}px`;
    el.style.backgroundPosition = `${x}px ${y}px`;
  }

  function fit() {
    if (!viewBox) return;
    if (!viewW || !viewH) { viewW = el.clientWidth; viewH = el.clientHeight; }
    if (!viewW || !viewH) return;
    const { x, y, width, height } = viewBox;
    // The free part of the pane: the whole of it, unless the drawing would then lie under the style panel or the
    // toolbar. A pane too narrow for the panel beside a drawing keeps its full width.
    let left = 0, top = 0, scale = 1;
    if (!emptyScene) {
      const fitted = () => clampScale(Math.min((viewW - left) / width, (viewH - top) / height));
      scale = fitted();
      if (viewW >= PANEL_ROOM * 2.5 && (viewW - width * scale) / 2 < PANEL_ROOM) left = PANEL_ROOM;
      const room = toolbarRoom(viewW);
      if (viewH >= room * 5 && (viewH - height * scale) / 2 < room) top = room;
      scale = fitted();
    }
    // Moved by whole units, so that at 100% the drawing's own whole coordinates still fall on whole pixels.
    state = { path, cx: x + width / 2 - Math.round(left / 2 / scale), cy: y + height / 2 - Math.round(top / 2 / scale), scale };
    draw();
  }

  function zoomAt(next: number, px: number, py: number) {
    if (!state) return;
    next = clampScale(next);
    state = {
      path,
      cx: state.cx + (px - viewW / 2) * (1 / state.scale - 1 / next),
      cy: state.cy + (py - viewH / 2) * (1 / state.scale - 1 / next),
      scale: next,
    };
    moving();
    draw();
  }

  function fail(text: string) {
    chunkGen++;
    scene = null;
    painting = false;
    world.replaceChildren();
    message.hidden = false;
    message.textContent = text;
    images?.revoke();
    images = null;
    editor.reset();
  }

  function applyChrome(picture: DrawingPicture) {
    el.style.backgroundColor = picture.background;
    gridStep = picture.grid ?? 0;
    el.style.backgroundImage = gridStep
      ? "radial-gradient(circle at .7px .7px, var(--background-modifier-border) .7px, transparent .7px)"
      : "";
    if (!gridStep) { el.style.backgroundSize = ""; el.style.backgroundPosition = ""; }
  }

  function parseSvg(markup: string): SVGSVGElement | null {
    const holder = document.createElement("div");
    holder.innerHTML = markup;
    return holder.querySelector("svg");
  }

  function appendChunk(svg: SVGSVGElement, chunk: string) {
    const parsed = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg">${chunk}</svg>`);
    if (!parsed) return;
    while (parsed.firstChild) svg.appendChild(parsed.firstChild);
  }

  function place(svg: SVGSVGElement, box: DrawingPicture["viewBox"]) {
    svg.style.left = `${box.x}px`;
    svg.style.top = `${box.y}px`;
  }

  function mount(text: string, dark: boolean) {
    const parsed = parseScene(text);
    if (!parsed.ok) { fail(parsed.error); return; }
    scene = parsed.scene;
    paint(parsed.scene, dark);
  }

  function paint(next: Scene, dark: boolean) {
    message.hidden = true;
    images?.revoke();
    images = openDrawingImages(next);
    patchDefs.clear();
    const heavy = next.elements.length > 400;
    const picture = renderDrawing(next, { dark, images: images.href, idPrefix: prefix, paper: false, omitMarkup: heavy });
    viewBox = picture.viewBox;
    emptyScene = !next.elements.some((e) => !e.isDeleted);
    applyChrome(picture);
    chunkGen++;
    clearTimeout(chunkTimer);
    if (!heavy) {
      world.innerHTML = picture.markup;
      const svg = svgOf();
      if (svg) place(svg, picture.viewBox);
      painting = false;
    } else {
      world.innerHTML = picture.shell;
      const svg = svgOf();
      if (svg) place(svg, picture.viewBox);
      const mine = chunkGen;
      let index = 0;
      painting = !!svg && picture.chunks.length > 0;
      const step = () => {
        if (mine !== chunkGen || !svg) return;
        const chunk = picture.chunks[index++];
        if (!chunk) return;
        appendChunk(svg, chunk);
        if (index < picture.chunks.length) chunkTimer = window.setTimeout(step, 0);
        else { painting = false; editor.painted(); }
      };
      if (painting) chunkTimer = window.setTimeout(step, 0);
    }
    if (!state) fit();
    else draw();
    editor.painted();
  }

  const nodeOf = (id: string): SVGElement | null => svgOf()?.querySelector<SVGElement>(`:scope > [data-id="${CSS.escape(id)}"]`) ?? null;

  // Draw each element again on its own and swap it in where its node was, or
  // where it belongs in the stacking order if it had none.
  function repaint(ids: Iterable<string>) {
    const svg = svgOf();
    if (!svg || !scene) return;
    const touched = new Set(ids);
    // A big change (select all, then move or undo) paints the whole drawing in chunks instead.
    if (touched.size > BULK) { paint(scene, darkSeen); return; }
    const order = new Map<string, number>();
    for (const id of touched) {
      const old = nodeOf(id);
      patchDefs.get(id)?.remove();
      patchDefs.delete(id);
      const elem = findElement(scene, id);
      if (!elem || elem.isDeleted) { old?.remove(); continue; }
      const picture = renderDrawing({ ...scene, elements: [elem] }, { dark: darkSeen, images: images?.href, idPrefix: `${prefix}p${++patches}`, paper: false });
      const parsed = parseSvg(picture.markup);
      const node = parsed?.querySelector<SVGElement>(":scope > [data-id]");
      const defs = parsed?.querySelector(":scope > defs");
      if (defs) { svg.insertBefore(defs, svg.firstChild); patchDefs.set(id, defs); }
      if (!node) { old?.remove(); continue; }
      if (old) { old.replaceWith(node); continue; }
      if (!order.size) scene.elements.forEach((e, i) => order.set(e.id, i));
      const at = order.get(id) ?? scene.elements.length;
      let before: SVGElement | null = null;
      for (let i = at + 1; i < scene.elements.length && !before; i++) before = nodeOf(scene.elements[i].id);
      svg.insertBefore(node, before);
    }
    emptyScene = !scene.elements.some((e) => !e.isDeleted);
  }

  // The stacking order changed and nothing else: the nodes already drawn go in the new order.
  function restack() {
    const svg = svgOf();
    if (!svg || !scene) return;
    const drawn = new Map([...svg.children].flatMap((node) => (node instanceof SVGElement && node.dataset.id ? [[node.dataset.id, node]] : [])));
    for (const e of scene.elements) { const node = drawn.get(e.id); if (node) svg.append(node); }
  }

  // The editor is created just below and fills this in. A gesture still in progress waits.
  const gate = { busy: () => false, prepare: (): string | null => null };
  // Filled in once the editor exists. A clean sibling copies the saved scene
  // into its own model; the writing view is not called.
  let takeSibling = (_text: string) => {};
  const owned = attachDrawing(path, {
    postpone: () => gate.busy(),
    prepare: () => gate.prepare(),
    adopt: (text) => takeSibling(text),
    begin: (text) => {
      textSeen = text;
      ours.push(text);
      if (ours.length > 4) ours.shift();
    },
    onWrote: () => { ws.vault.written(owned.path()); },
  });

  function changed() {
    if (!scene) return;
    // A closing window takes no edit: the drawing goes back to the last text it accepted
    // (S1208 RA review r8).
    if (editsFrozen()) {
      const accepted = owned.dirty ? owned.text() : textSeen;
      editor.reset();
      mount(accepted, darkSeen);
      return;
    }
    owned.setText(serializeScene(scene));
    owned.touch();
  }

  function persist(): Promise<boolean> {
    if (gone || !scene) return Promise.resolve(true);
    return owned.flush();
  }

  const toScene = (clientX: number, clientY: number): Point => {
    const rect = el.getBoundingClientRect();
    const s = state ?? { cx: 0, cy: 0, scale: 1 };
    return [s.cx + (clientX - rect.left - viewW / 2) / s.scale, s.cy + (clientY - rect.top - viewH / 2) / s.scale];
  };
  const toScreen = (p: Point): Point => {
    const s = state ?? { cx: 0, cy: 0, scale: 1 };
    return [viewW / 2 + (p[0] - s.cx) * s.scale, viewH / 2 + (p[1] - s.cy) * s.scale];
  };

  const editor = drawingEditor({
    el,
    scene: () => scene,
    ready: () => !!scene && !painting && !!state,
    toScene,
    toScreen,
    scale: () => state?.scale ?? 1,
    node: nodeOf,
    repaint,
    restack,
    filesChanged() { if (scene) paint(scene, darkSeen); },
    changed,
  });
  gate.busy = () => editor.busy;
  gate.prepare = () => {
    editor.endLive();
    return scene ? serializeScene(scene) : null;
  };
  takeSibling = (text) => {
    const parsed = parseScene(text);
    if (!parsed.ok || text === textSeen) return;
    scene = parsed.scene;
    textSeen = text;
    ours.length = 0;
    const dark = document.documentElement.classList.contains("theme-dark");
    darkSeen = dark;
    editor.reset();
    if (text.length > HEAVY_TEXT) paint(parsed.scene, dark);
    else mount(text, dark);
  };

  function load() {
    const gen = ++loadGen;
    // Keep the current paint running until different content replaces it.
    // Duplicate watcher events may read identical bytes during chunked paint.
    const adopt = owned.dirty;
    clearTimeout(parseTimer);
    void (adopt ? Promise.resolve(owned.text()) : api.readNote(owned.path())).then((text) => {
      if (gen !== loadGen) return;
      const dark = document.documentElement.classList.contains("theme-dark");
      if ((text === textSeen || ours.includes(text)) && dark === darkSeen && svgOf()) return;
      // Someone else changed the file: it wins over edits not yet saved, as on a canvas.
      // Reopening a dirty drawing keeps the owned text instead.
      if (!adopt) owned.drop();
      ours.length = 0;
      textSeen = text;
      darkSeen = dark;
      parseTimer = window.setTimeout(() => {
        if (gen !== loadGen) return;
        editor.reset();
        if (text.length > HEAVY_TEXT) {
          const parsed = parseScene(text);
          if (!parsed.ok) { fail(parsed.error); return; }
          scene = parsed.scene;
          parseTimer = window.setTimeout(() => { if (gen === loadGen) paint(parsed.scene, dark); }, 0);
          return;
        }
        mount(text, dark);
      }, 0);
    }, () => { if (gen === loadGen) fail("This drawing couldn’t be read."); });
  }

  for (const [label, glyph, action] of [
    ["Zoom in", "plus", () => zoomAt((state?.scale ?? 1) * Math.SQRT2, viewW / 2, viewH / 2)],
    ["Zoom out", "minus", () => zoomAt((state?.scale ?? 1) / Math.SQRT2, viewW / 2, viewH / 2)],
    ["Reset zoom", "rotate-cw", () => zoomAt(1, viewW / 2, viewH / 2)],
    ["Zoom to fit", "maximize", () => fit()],
  ] as const) {
    zoom.append(keyButton(icon(glyph), label, (event) => {
      if (event.type === "keydown") event.stopPropagation();
      action();
      el.focus({ preventScroll: true });
    }));
  }

  const resize = new ResizeObserver(([entry]) => {
    viewW = entry.contentRect.width;
    viewH = entry.contentRect.height;
    if (viewBox && !state) fit();
    else if (state) draw();
  });
  resize.observe(el);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  const unwatch = ws.vault.onModified((changedPath) => {
    deliverForeignChange(changedPath === owned.path(), owned.echoing, () => owned.drop(), () => { load(); });
  });

  el.addEventListener("wheel", (event) => {
    event.preventDefault();
    if (!state || (event.target as Element).closest(".drawing-controls, .drawing-toolbar, .drawing-style, .drawing-help")) return;
    const rect = el.getBoundingClientRect();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewH : 1;
    if (event.ctrlKey || space) zoomAt(state.scale * 2 ** (-event.deltaY * unit / 300), event.clientX - rect.left, event.clientY - rect.top);
    else {
      state = {
        path,
        cx: state.cx + (event.deltaX + (event.shiftKey ? event.deltaY : 0)) * unit * 0.93 / state.scale,
        cy: state.cy + (event.shiftKey ? 0 : event.deltaY * unit * 0.93 / state.scale),
        scale: state.scale,
      };
      moving();
      draw();
    }
  }, { passive: false });
  el.addEventListener("keydown", (event) => {
    if ((event.target as Element).closest(".drawing-controls, .drawing-toolbar, .drawing-style, .drawing-help, .drawing-text-editor")) return;
    if (event.code === "Space" || event.key === " ") {
      event.preventDefault();
      space = true;
      el.classList.add("is-grabbable");
    }
  });
  const releaseSpace = () => { space = false; el.classList.remove("is-grabbable"); };
  el.addEventListener("keyup", (event) => { if (event.code === "Space" || event.key === " ") releaseSpace(); });
  el.addEventListener("focusout", (event) => { if (!el.contains(event.relatedTarget as Node | null)) releaseSpace(); });
  el.addEventListener("pointerdown", (event) => {
    if ((event.target as Element).closest(".drawing-controls, .drawing-toolbar, .drawing-style, .drawing-help")) return;
    if (!state || (event.button !== 1 && !(event.button === 0 && space))) return;
    event.preventDefault();
    event.stopPropagation();
    cancelDrag?.();
    el.classList.add("is-panning");
    const start = state;
    const originX = event.clientX, originY = event.clientY;
    cancelDrag = dragPointer(event, el, (move) => {
      state = { path, scale: start.scale, cx: start.cx - (move.clientX - originX) / start.scale, cy: start.cy - (move.clientY - originY) / start.scale };
      moving();
      draw();
    }, () => { el.classList.remove("is-panning"); cancelDrag = undefined; });
  }, true);
  el.addEventListener("auxclick", (event) => { if (event.button === 1) event.preventDefault(); });

  const flush = () => { void persist(); };
  window.addEventListener("beforeunload", flush);
  // A rename rewrites links in text elements. A clean drawing keeps the bytes it was read with,
  // apart from the link text; a dirty one keeps the user's edits. Undo records take the new text
  // too, so undoing a later stroke does not put the old link back (S1208 TL).
  const untrackDrawing = trackDrawing({
    get path() { return owned.path(); },
    save: async () => { await persist(); },
    move(change: SurfaceChange) {
      if (!scene) return;
      if (change.markdown) editor.rewriteTexts(change.markdown);
      // Undo to depth zero serializes this source even if the scene is dirty now.
      scene.source = change(scene.source) ?? scene.source;
      if (!scene.dirty) {
        textSeen = scene.source;
      } else {
        // The echo of the link write drops the pending save. Put the edited scene back and arm it again.
        owned.setText(serializeScene(scene));
        owned.touch();
      }
    },
    expect(text) {
      ours.push(text);
      if (ours.length > 4) ours.shift();
    },
  });
  // Finish text that is still being typed before writing. A rename flushes,
  // then moves the file, then closes this tab: the path-owned writer follows
  // the new path, so this close does not bring the old file back. A drag in
  // progress is dropped, the same as closing the tab.

  load();
  return {
    el,
    dispose() {
      // Drop a gesture in progress first, so what's saved is the last finished edit.
      editor.dispose();
      flush();
      gone = true;
      window.removeEventListener("beforeunload", flush);
      owned.detach();
      untrackDrawing();
      loadGen++;
      chunkGen++;
      clearTimeout(parseTimer);
      clearTimeout(chunkTimer);
      clearTimeout(rest);
      cancelDrag?.();
      resize.disconnect();
      theme.disconnect();
      unwatch();
      images?.revoke();
      el.remove();
    },
  };
}
