// Copied drawing elements, as the JSON text Excalidraw itself puts on the clipboard, so a copy goes
// between Grove's drawings, windows and vaults, and to and from Excalidraw.

import { cloneRecord, newElementRecord, type DrawingElement, type Json, type JsonObject, type Point, type Scene, type Stamp } from "./scene";

const TYPE = "excalidraw/clipboard";
const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);

export interface DrawingClip { elements: JsonObject[]; files: Record<string, JsonObject> }

/** The clipboard text for `elements` of `scene`, with the image files they use. */
export function clipText(scene: Scene, elements: readonly DrawingElement[]): string {
  const files: Record<string, Json> = {};
  const all = isObject(scene.data.files) ? scene.data.files : {};
  for (const el of elements) {
    const id = el.raw.fileId;
    if (typeof id === "string" && all[id] !== undefined) files[id] = all[id];
  }
  return JSON.stringify({ type: TYPE, elements: elements.map((el) => el.raw), files });
}

/** The elements in clipboard text, or null when it is not a copy from a drawing (a whole `.excalidraw` file counts). */
export function parseClip(text: string): DrawingClip | null {
  if (!/^\s*\{/.test(text)) return null;
  let data: unknown;
  try { data = JSON.parse(text); } catch { return null; }
  if (!isObject(data) || (data.type !== TYPE && data.type !== "excalidraw") || !Array.isArray(data.elements)) return null;
  const elements = data.elements.filter((e): e is JsonObject => isObject(e) && typeof e.id === "string" && typeof e.type === "string" && e.isDeleted !== true);
  if (!elements.length) return null;
  const files: Record<string, JsonObject> = {};
  if (isObject(data.files)) for (const [id, file] of Object.entries(data.files)) if (isObject(file)) files[id] = file;
  return { elements, files };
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
