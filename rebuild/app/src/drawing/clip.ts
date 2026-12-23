// Copied drawing elements, as the JSON text Excalidraw itself puts on the clipboard, so a copy goes
// between Grove's drawings, windows and vaults, and to and from Excalidraw.

import { cloneRecord, newElementRecord, type DrawingElement, type Json, type JsonObject, type Point, type Scene, type Stamp } from "./scene";

const TYPE = "excalidraw/clipboard";
const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);

export interface DrawingClip { elements: JsonObject[]; files: Record<string, JsonObject> }

/** The image files in `all` that `elements` use. A drawing keeps a deleted picture's bytes too: those never go along. */
function filesOf(elements: readonly JsonObject[], all: Json | undefined): Record<string, JsonObject> {
  const used = new Set(elements.map((e) => e.fileId));
  return isObject(all) ? Object.fromEntries(Object.entries(all).filter((f): f is [string, JsonObject] => used.has(f[0]) && isObject(f[1]))) : {};
}

/** The clipboard text for `elements` of `scene`, with the image files they use. */
export function clipText(scene: Scene, elements: readonly DrawingElement[]): string {
  const raws = elements.map((el) => el.raw);
  return JSON.stringify({ type: TYPE, elements: raws, files: filesOf(raws, scene.data.files) });
}

/**
 * The elements in clipboard text and the files they use, or null when it is not a copy from a drawing
 * (a whole `.excalidraw` file counts). A drawing with nothing live in it is an empty clip, not null:
 * null is pasted as text, and that would be the whole drawing, its deleted pictures' bytes too.
 */
export function parseClip(text: string): DrawingClip | null {
  if (!/^\s*\{/.test(text)) return null;
  let data: unknown;
  try { data = JSON.parse(text); } catch { return null; }
  if (!isObject(data) || (data.type !== TYPE && data.type !== "excalidraw")) return null;
  const elements = (Array.isArray(data.elements) ? data.elements : []).filter((e): e is JsonObject => isObject(e) && typeof e.id === "string" && typeof e.type === "string" && e.isDeleted !== true);
  return { elements, files: filesOf(elements, data.files) };
}

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : 0;

const round = (v: number) => Math.round(v * 1e4) / 1e4;

/** The middle of the copied elements' box, turned elements by their unturned box. */
export function clipCentre(clip: DrawingClip): Point {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const take = (x: number, y: number) => { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); };
  for (const e of clip.elements) {
    const x = num(e.x), y = num(e.y);
    // A line may reach left of and above its x and y.
    if (Array.isArray(e.points) && e.points.length) for (const p of e.points) { if (Array.isArray(p)) take(x + num(p[0]), y + num(p[1])); }
    else { take(x, y); take(x + num(e.width), y + num(e.height)); }
  }
  return [(left + right) / 2, (top + bottom) / 2];
}

/**
 * New records for the copied elements, moved by `dx`, `dy`: new ids and groups, with labels, bound
 * arrows and frames pointing at the copies. A tie to an element that wasn't copied is dropped.
 */
export function placeClip(clip: DrawingClip, dx: number, dy: number, stamp: Stamp = {}): JsonObject[] {
  const ids = new Map<string, string>(), groups = new Map<string, string>();
  const fresh = clip.elements.map((e) => newElementRecord(String(e.type), {}, stamp));
  clip.elements.forEach((e, i) => ids.set(e.id as string, fresh[i].id as string));
  const groupOf = (id: string) => {
    let next = groups.get(id);
    if (!next) groups.set(id, next = newElementRecord("rectangle", {}, stamp).id as string);
    return next;
  };
  const tie = (v: Json | undefined): Json => isObject(v) && ids.has(v.elementId as string) ? { ...v, elementId: ids.get(v.elementId as string)! } : null;
  return clip.elements.map((source, i) => {
    const e = cloneRecord(source), base = fresh[i];
    // `index` is Excalidraw's place in the file it came from; it gives the element a new one.
    delete e.index;
    Object.assign(e, { id: base.id, seed: base.seed, version: 1, versionNonce: base.versionNonce, updated: base.updated, isDeleted: false });
    e.x = round(num(e.x) + dx);
    e.y = round(num(e.y) + dy);
    if (Array.isArray(e.groupIds)) e.groupIds = e.groupIds.filter((g): g is string => typeof g === "string").map(groupOf);
    if ("frameId" in e) e.frameId = ids.get(e.frameId as string) ?? null;
    if ("containerId" in e) e.containerId = ids.get(e.containerId as string) ?? null;
    for (const key of ["startBinding", "endBinding"]) if (key in e) e[key] = tie(e[key]);
    if (Array.isArray(e.boundElements)) {
      const bound = e.boundElements.flatMap((b) => isObject(b) && ids.has(b.id as string) ? [{ ...b, id: ids.get(b.id as string)! }] : []);
      e.boundElements = bound.length ? bound : null;
    }
    return e;
  });
}
