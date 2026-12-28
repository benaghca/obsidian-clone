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
      // A text card made into its note's card: the file takes the text's place in the record.
      if (n.type === "text" && next.type === "file") return Object.fromEntries(Object.entries(n).map(([key, value]) => key === "type" ? [key, "file"] : key === "text" ? ["file", next.file] : [key, value]));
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
    const cards = cardIds(data);
    for (const edge of edges) {
      const index = data.edges.findIndex((e: CanvasEdge | null) => e?.id === edge.id);
      if (index < 0) { if (edge.fromNode && edge.toNode && endsOn(cards, edge.fromNode, edge.toNode)) data.edges.push(edge); continue; } // a patch of an edge deleted meanwhile is dropped
      let old = data.edges[index];
      // A reconnect is checked with both of its ends as they will be.
      const from = "fromNode" in edge ? edge.fromNode : old?.fromNode, to = "toNode" in edge ? edge.toNode : old?.toNode;
      if ((from !== old?.fromNode || to !== old?.toNode) && !endsOn(cards, from, to)) continue;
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
/** The ids of a board's cards, or null for a board with no card list (nothing to check against). */
function cardIds(data: { [key: string]: unknown }): Set<string> | null {
  if (!Array.isArray(data.nodes)) return null;
  return new Set(data.nodes.flatMap((n: { id?: unknown } | null) => n && typeof n.id === "string" ? [n.id] : []));
}

/**
 * True when both ends of `edge` are cards of the board (S1208 SK review r4, r5): a new edge, a
 * drag-to-create's edge or a reconnect to a card another writer deleted meanwhile is not saved
 * dangling. Every edge an edit adds or reconnects passes here, in `editCanvas` and `rebaseCanvas`.
 */
function endsOn(cards: Set<string> | null, from: unknown, to: unknown): boolean {
  return !cards || typeof from === "string" && typeof to === "string" && cards.has(from) && cards.has(to);
}

type Rec = Record<string, unknown> & { id?: unknown };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const recs = (list: unknown): Rec[] => Array.isArray(list) ? list : [];
const byId = (list: unknown) => new Map(recs(list).flatMap((r) => r && typeof r.id === "string" ? [[r.id, r] as const] : []));

/**
 * One view's edit, the change from `before` to `after`, made on `onto` instead (S1208 SK review
 * r5): the board as this page holds it now, which another split of the same board may have
 * changed since that view drew. Cards and edges the edit added, removed or changed are applied by
 * id, and only the fields it changed; a z-order change reorders the cards it moved. The rest
 * stays as `onto` has it. An edge whose card is gone is dropped, as `editCanvas` does.
 */
export function rebaseCanvas(before: string, after: string, onto: string, removedEdges: ReadonlySet<string> = new Set()): string {
  let b: Rec, a: Rec, o: Rec;
  try { b = JSON.parse(before); a = JSON.parse(after); o = JSON.parse(onto); } catch { return after; }
  if (![a, b, o].every((x) => x && typeof x === "object" && !Array.isArray(x))) return after;
  for (const key of Object.keys(a)) if (key !== "nodes" && key !== "edges" && !same(a[key], b[key])) o[key] = a[key];
  for (const key of Object.keys(b)) if (key !== "nodes" && key !== "edges" && !(key in a)) delete o[key];
  const removed = new Set<string>();
  for (const list of ["nodes", "edges"] as const) {
    if (!(list in a) && !(list in o)) continue;
    const was = byId(b[list]), now = byId(a[list]), mine = recs(a[list]);
    for (const id of was.keys()) if (!now.has(id) && list === "nodes") removed.add(id);
    // An edge the edit dropped with a card it removed is not removed by id: the board may have
    // reconnected it, and the last filter drops it only if its ends now include that card (r7).
    // One the user removed itself (`removedEdges`, review r8) goes by id, wherever it ends now.
    const withCard = (x: Rec | undefined) => list === "edges" && !!x && !removedEdges.has(x.id as string) && (removed.has(x.fromNode as string) || removed.has(x.toNode as string));
    let out = recs(o[list]).filter((r) => !(r && typeof r.id === "string" && was.has(r.id) && !now.has(r.id) && !withCard(was.get(r.id))));
    // Cards first, so an edge's ends are checked against the board's cards as they end up.
    const cards = list === "edges" ? cardIds(o) : null;
    out = out.map((r) => {
      const x = r && typeof r.id === "string" ? was.get(r.id) : undefined, y = x && now.get(r.id as string);
      if (!x || !y || same(x, y)) return r;
      const next: Rec = {};
      for (const [k, v] of Object.entries(y)) if (!same(x[k], v)) next[k] = v; else if (k in r) next[k] = r[k];
      for (const [k, v] of Object.entries(r)) if (!(k in next) && !(k in x)) next[k] = v;
      // A reconnect to a card that is gone here is left out; the edge stays as it was (review r6).
      if (cards && (!same(next.fromNode, r.fromNode) || !same(next.toNode, r.toNode)) && !endsOn(cards, next.fromNode, next.toNode)) return r;
      return next;
    });
    // The records the edit reordered take its order, in the places they hold.
    const moved = (ids: unknown[]) => ids.filter((id) => typeof id === "string" && was.has(id) && now.has(id));
    const order = moved(mine.map((r) => r?.id));
    if (!same(moved(recs(b[list]).map((r) => r?.id)), order)) {
      const at = new Map(out.map((r, i) => [r?.id, i]));
      const slots = order.map((id) => at.get(id)).filter((i): i is number => i !== undefined).sort((x, y) => x - y);
      const recsOf = order.filter((id) => at.has(id)).map((id) => out[at.get(id)!]);
      slots.forEach((slot, i) => { out[slot] = recsOf[i]; });
    }
    // New records go after the one before them in the edit, else first.
    mine.forEach((r, i) => {
      if (!r || typeof r.id !== "string" || was.has(r.id) || out.some((q) => q?.id === r.id)) return;
      let at = 0;
      for (let k = i - 1; k >= 0; k--) { const j = out.findIndex((q) => q && q.id === mine[k]?.id); if (j >= 0) { at = j + 1; break; } }
      out.splice(at, 0, r);
    });
    o[list] = out;
  }
  const cards = cardIds(o);
  if (Array.isArray(o.edges)) {
    const was = byId(b.edges), now = byId(a.edges);
    o.edges = recs(o.edges).filter((e) => {
      if (!e) return true;
      if (removed.has(e.fromNode as string) || removed.has(e.toNode as string)) return false;
      // A new edge needs both its cards; a changed one was checked as it was patched.
      const added = typeof e.id === "string" && !was.has(e.id) && now.has(e.id);
      return !added || endsOn(cards, e.fromNode, e.toNode);
    });
  }
  return format(o);
}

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

interface FileCard { path: string; start: number; end: number; id: string | null }

/** File-card moves read from a board's change: old path to new path, and the cards that moved. */
export interface FileMoves { paths: Map<string, string>; cards: Set<string>; targets: Map<string, string> }

/**
 * The moves of file cards (old path to new path) that turn `before` into `after`, when that is all
 * that differs between them: every other byte is the same. Empty when they are equal. Null when
 * anything else differs, when one path goes two ways, or when a new path is also an old one
 * (S1208 SK review r3). Only the cards that moved are named (review r5): no rename was heard, so
 * another card on the old path, one the user added since, keeps the file the user chose.
 */
export function filePathMoves(before: string, after: string): FileMoves | null {
  if (before === after) return { paths: new Map(), cards: new Set(), targets: new Map() };
  let a: FileCard[], b: FileCard[];
  try { a = fileCards(before); b = fileCards(after); } catch { return null; }
  if (a.length !== b.length) return null;
  const blank = (text: string, cards: FileCard[]) => {
    let out = "", at = 0;
    for (const card of cards) { out += text.slice(at, card.start) + '""'; at = card.end; }
    return out + text.slice(at);
  };
  if (blank(before, a) !== blank(after, b)) return null;
  const moves = new Map<string, string>(), cards = new Set<string>(), targets = new Map<string, string>();
  for (let k = 0; k < a.length; k++) {
    const from = a[k].path, to = b[k].path;
    // A changed escape spelling is an external byte edit too. Only infer
    // substitutions that can reconstruct every file field exactly.
    const raw = after.slice(b[k].start, b[k].end);
    if (from === to) {
      if (raw !== before.slice(a[k].start, a[k].end)) return null;
      continue;
    }
    if (raw !== JSON.stringify(to)) return null;
    if (moves.has(from) && moves.get(from) !== to) return null;
    // A card with no id can't be told from another on its path: not read as a move.
    const id = a[k].id;
    if (id === null || id !== b[k].id || targets.has(id)) return null;
    moves.set(from, to);
    cards.add(id);
    targets.set(id, to);
  }
  for (const to of moves.values()) if (moves.has(to)) return null;
  // A move moves every card on its path (S1208 SK review r4): a change that left another card on
  // a path it moved is a change to those cards, not a move, so it is not read as one.
  for (let k = 0; k < a.length; k++) if ((moves.get(a[k].path) ?? a[k].path) !== b[k].path) return null;
  return { paths: moves, cards, targets };
}

/** A split may have already followed a different rename. Verify every changed
 * card by id before treating a path substitution as a merge. */
export function canApplyFileMoves(text: string, moves: FileMoves): boolean {
  let cards: FileCard[];
  try { cards = fileCards(text); } catch { return false; }
  const found = new Set<string>();
  for (const { id, path } of cards) {
    if (id === null || !moves.targets.has(id)) continue;
    if (found.has(id) || (moves.paths.get(path) ?? path) !== moves.targets.get(id)) return false;
    found.add(id);
  }
  return found.size === moves.targets.size;
}

/** `text` with each card `moves` names, still on its old path, put on its new path; null when none is. */
export function applyFileMoves(text: string, moves: FileMoves): string | null {
  if (!moves.paths.size) return null;
  let cards: FileCard[];
  try { cards = fileCards(text); } catch { return null; }
  let out = text, moved = false;
  for (const card of cards.reverse()) {
    const to = moves.paths.get(card.path);
    if (to === undefined || card.id === null || !moves.cards.has(card.id)) continue;
    out = out.slice(0, card.start) + JSON.stringify(to) + out.slice(card.end);
    moved = true;
  }
  return moved ? out : null;
}

/**
 * Where the `file` string of each file card in the top-level `nodes` array is in `text`. A UTF-8
 * BOM is read past (S1208 SK review r8): the places are in `text` itself, so a patch keeps it.
 */
function fileCards(text: string): FileCard[] {
  const bom = text.startsWith("\uFEFF") ? 1 : 0;
  const data = JSON.parse(text.slice(bom)); // a broken board throws here, so the walk below sees valid JSON
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const cards: FileCard[] = [];
  let i = bom;
  const space = () => { while (i < text.length && " \t\n\r".includes(text[i])) i++; };
  const string = () => { const start = i++; while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1; i++; return start; };
  // role: what the value is: the board, its nodes array, one node, or anything else.
  const value = (role: "board" | "nodes" | "node" | "other"): void => {
    space();
    const c = text[i];
    if (c === "{") {
      i++;
      let type: unknown, id: string | null = null, file: FileCard | null = null;
      for (space(); text[i] !== "}"; space()) {
        if (text[i] === ",") { i++; space(); }
        const keyStart = string();
        const key = JSON.parse(text.slice(keyStart, i)) as string;
        space(); i++; space();
        const at = i;
        value(role === "board" && key === "nodes" ? "nodes" : "other");
        if (role !== "node" || text[at] !== '"') continue;
        if (key === "type") type = JSON.parse(text.slice(at, i));
        else if (key === "id") id = JSON.parse(text.slice(at, i)) as string;
        else if (key === "file") file = { path: JSON.parse(text.slice(at, i)) as string, start: at, end: i, id: null };
      }
      i++;
      if (role === "node" && type === "file" && file) cards.push({ ...file, id });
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
