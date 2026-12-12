import { isUnder, movedPath } from "../paths";
import type { CanvasEdge, CanvasNode } from "./model";

// Keep raw records separate from the tolerant rendering projection. Only the
// fields actually edited are patched; unknown records/keys retain their order.
export function editCanvas(source: string, changed: CanvasNode[], deleted = new Set<string>(), added: CanvasNode[] = [], edges: CanvasEdge[] = [], deletedEdges = new Set<string>()) {
  let data;
  try { data = JSON.parse(source); } catch { data = {}; }
  if (!data || typeof data !== "object" || Array.isArray(data)) data = {};
  const changes = new Map(changed.map(n => [n.id, n]));
  if (Array.isArray(data.nodes)) data.nodes = data.nodes.filter((n: CanvasNode | null) => !n || !deleted.has(n.id)).map((n: CanvasNode | null) => {
    const next = n && changes.get(n.id);
    if (next) {
      // Only the fields a change names are patched: a card's other fields stay as the board has them.
      for (const key of ["x", "y", "width", "height"] as const) if (key in next && n[key] !== next[key]) n[key] = next[key];
      if ("color" in next && n.color !== next.color) { if (next.color === undefined) delete n.color; else n.color = next.color; }
      if (typeof next.text === "string" && n.text !== next.text) n.text = next.text;
      if (n.type === "group") for (const key of ["background", "backgroundStyle"] as const) if (key in next) { if (next[key]) n[key] = next[key]; else delete n[key]; }
      if (n.type === "group" && "label" in next) { if (next.label) n.label = next.label; else delete n.label; }
    }
    return n;
  });
  if ((deleted.size || deletedEdges.size) && Array.isArray(data.edges)) data.edges = data.edges.filter((e: CanvasEdge | null) => !e || !deletedEdges.has(e.id) && !deleted.has(e.fromNode) && !deleted.has(e.toNode));
  if (added.length) {
    if (!Array.isArray(data.nodes)) data.nodes = [];
    data.nodes.unshift(...added.filter(n => n.type === "group"));
    data.nodes.push(...added.filter(n => n.type !== "group"));
    if (!("edges" in data)) data.edges = [];
  }
  if (edges.length) {
    if (!Array.isArray(data.edges)) data.edges = [];
    for (const edge of edges) {
      const index = data.edges.findIndex((e: CanvasEdge | null) => e?.id === edge.id);
      if (index < 0) { if (edge.fromNode && edge.toNode) data.edges.push(edge); continue; } // a patch of an edge deleted meanwhile is dropped
      let old = data.edges[index];
      const keys = ["fromNode", "fromSide", "toNode", "toSide", "fromEnd", "toEnd", "color", "label"] as const;
      for (const key of keys) if (key in edge) {
        const value = edge[key];
        if (value === undefined || key === "label" && value === "") delete old[key];
        else if (key in old) old[key] = value;
        else {
          // Insert new native fields in native order without moving old keys.
          const entries = Object.entries(old), before = entries.findIndex(([k]) => keys.indexOf(k as typeof key) > keys.indexOf(key));
          entries.splice(before < 0 ? entries.length : before, 0, [key, value]);
          old = Object.fromEntries(entries);
        }
      }
      data.edges[index] = old;
    }
  }
  return format(data);
}
/**
 * The edge changes whose ends are cards of `source` or of `added` (S1208 SK review r4): a new edge
 * or a reconnect to a card another writer deleted during the gesture is left out, not saved
 * dangling. Changes that name no end pass.
 */
export function edgesWithEnds<T extends Partial<CanvasEdge>>(source: string, edges: T[], added: readonly { id: string }[] = []): T[] {
  let nodes: unknown;
  try { nodes = JSON.parse(source)?.nodes; } catch { return edges; }
  const ids = new Set<string>(added.map((n) => n.id));
  if (Array.isArray(nodes)) for (const n of nodes) if (n && typeof n.id === "string") ids.add(n.id);
  return edges.filter((edge) => (!("fromNode" in edge) || ids.has(edge.fromNode!)) && (!("toNode" in edge) || ids.has(edge.toNode!)));
}

/**
 * After `from` (a file or a folder) moved to `to`, point the board's file cards at the new
 * paths, as Obsidian does (S1208 SK). Only the matched `file` strings are replaced: every other
 * byte of the board stays as it was. Null when no card moved or the text is not a board.
 */
export function retargetFileCards(source: string, from: string, to: string): string | null {
  // Most boards and most undo snapshots never mention the path: skip them without a parse. A
  // board that escapes "/" or writes \u escapes can spell the path differently, so it is read.
  if (!source.includes(JSON.stringify(from).slice(0, -1)) && !/\\[u/]/.test(source)) return null;
  let cards: FileCard[];
  try { cards = fileCards(source); } catch { return null; }
  let out = source, moved = false;
  for (const card of cards.reverse()) {
    if (!isUnder(card.path, from)) continue;
    out = out.slice(0, card.start) + JSON.stringify(movedPath(card.path, from, to)) + out.slice(card.end);
    moved = true;
  }
  return moved ? out : null;
}

interface FileCard { path: string; start: number; end: number }

/**
 * The moves of file cards (old path to new path) that turn `before` into `after`, when that is all
 * that differs between them: every other byte is the same. Empty when they are equal. Null when
 * anything else differs, when one path goes two ways, or when a new path is also an old one
 * (S1208 SK review r3).
 */
export function filePathMoves(before: string, after: string): Map<string, string> | null {
  if (before === after) return new Map();
  let a: FileCard[], b: FileCard[];
  try { a = fileCards(before); b = fileCards(after); } catch { return null; }
  if (a.length !== b.length) return null;
  const blank = (text: string, cards: FileCard[]) => {
    let out = "", at = 0;
    for (const card of cards) { out += text.slice(at, card.start) + '""'; at = card.end; }
    return out + text.slice(at);
  };
  if (blank(before, a) !== blank(after, b)) return null;
  const moves = new Map<string, string>();
  for (let k = 0; k < a.length; k++) {
    const from = a[k].path, to = b[k].path;
    if (from === to) continue;
    if (moves.has(from) && moves.get(from) !== to) return null;
    moves.set(from, to);
  }
  for (const to of moves.values()) if (moves.has(to)) return null;
  // A move moves every card on its path (S1208 SK review r4): a change that left another card on
  // a path it moved is a change to those cards, not a move, so it is not read as one.
  for (let k = 0; k < a.length; k++) if ((moves.get(a[k].path) ?? a[k].path) !== b[k].path) return null;
  return moves;
}

/** `text` with each file card on a path in `moves` put on its new path; null when none is. */
export function applyFileMoves(text: string, moves: ReadonlyMap<string, string>): string | null {
  if (!moves.size) return null;
  let cards: FileCard[];
  try { cards = fileCards(text); } catch { return null; }
  let out = text, moved = false;
  for (const card of cards.reverse()) {
    const to = moves.get(card.path);
    if (to === undefined) continue;
    out = out.slice(0, card.start) + JSON.stringify(to) + out.slice(card.end);
    moved = true;
  }
  return moved ? out : null;
}

/** Where the `file` string of each file card in the top-level `nodes` array is in `text`. */
function fileCards(text: string): FileCard[] {
  const data = JSON.parse(text); // a broken board throws here, so the walk below sees valid JSON
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const cards: FileCard[] = [];
  let i = 0;
  const space = () => { while (i < text.length && " \t\n\r".includes(text[i])) i++; };
  const string = () => { const start = i++; while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1; i++; return start; };
  // role: what the value is: the board, its nodes array, one node, or anything else.
  const value = (role: "board" | "nodes" | "node" | "other"): void => {
    space();
    const c = text[i];
    if (c === "{") {
      i++;
      let type: unknown, file: FileCard | null = null;
      for (space(); text[i] !== "}"; space()) {
        if (text[i] === ",") { i++; space(); }
        const keyStart = string();
        const key = JSON.parse(text.slice(keyStart, i)) as string;
        space(); i++; space();
        const at = i;
        value(role === "board" && key === "nodes" ? "nodes" : "other");
        if (role !== "node" || text[at] !== '"') continue;
        if (key === "type") type = JSON.parse(text.slice(at, i));
        else if (key === "file") file = { path: JSON.parse(text.slice(at, i)) as string, start: at, end: i };
      }
      i++;
      if (role === "node" && type === "file" && file) cards.push(file);
    } else if (c === "[") {
      i++;
      for (space(); text[i] !== "]"; space()) {
        if (text[i] === ",") { i++; continue; }
        value(role === "nodes" ? "node" : "other");
      }
      i++;
    } else if (c === '"') string();
    else while (i < text.length && !",}] \t\n\r".includes(text[i])) i++;
  };
  value("board");
  return cards;
}
// Obsidian's tab-indented JSON: flat records on one line, nested records
// expanded, compact scalar arrays, and no trailing newline.
function format(value: unknown, depth = 0, key = ""): string {
  if (!value || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value), array = Array.isArray(value);
  if (!entries.length || (depth > 1 || array && key !== "nodes" && key !== "edges") && entries.every(([, v]) => !v || typeof v !== "object")) return JSON.stringify(value);
  const indent = "\t".repeat(depth + 1);
  return (array ? "[" : "{") + "\n" + entries.map(([k, v]) => indent + (array ? "" : JSON.stringify(k) + ":") + format(v, depth + 1, k)).join(",\n") + "\n" + "\t".repeat(depth) + (array ? "]" : "}");
}
