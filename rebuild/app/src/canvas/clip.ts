// Copied Canvas cards. The clipboard gets their text (a text card's Markdown, a file card's embed, a
// link card's address), which any note or app can take. The cards themselves, with their sizes,
// colours and the edges between them, are kept here and go with that text: a paste on a board puts
// them back only while the clipboard still holds it, so anything copied later is what gets pasted.

import type { CanvasEdge, CanvasNode } from "./model";

export interface CanvasClip { text: string; nodes: CanvasNode[]; edges: CanvasEdge[] }
let clip: CanvasClip | null = null;

const newId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 16);
/** Clipboards may change line ends. */
const plain = (text: string) => text.replace(/\r\n?/g, "\n").trim();

function cardText(n: CanvasNode): string {
  if (n.type === "text") return n.text ?? "";
  if (n.type === "file") return n.file ? `![[${n.file}${n.subpath ?? ""}]]` : "";
  return (n.type === "link" ? n.url : n.label) ?? "";
}

/** The cards `ids` of the board `source` and the edges between them, or null for no cards. */
export function pickCards(source: string, ids: ReadonlySet<string>): Pick<CanvasClip, "nodes" | "edges"> | null {
  let data: { nodes?: (CanvasNode | null)[]; edges?: (CanvasEdge | null)[] };
  // The board's own records, so fields Grove doesn't know are copied too.
  try { data = JSON.parse(source); } catch { return null; }
  const nodes = (data.nodes ?? []).filter((n): n is CanvasNode => !!n && ids.has(n.id));
  if (!nodes.length) return null;
  return { nodes, edges: (data.edges ?? []).filter((e): e is CanvasEdge => !!e && ids.has(e.fromNode) && ids.has(e.toNode)) };
}

/**
 * Keep the cards `ids` of the board `source`, and return the text for the clipboard, or null for no
 * cards. `forget` puts back what was kept before, for a clipboard that did not take the text.
 */
export function copyCards(source: string, ids: ReadonlySet<string>): { text: string; forget(): void } | null {
  const picked = pickCards(source, ids);
  if (!picked) return null;
  const { nodes, edges } = picked;
  // Never empty: an empty clipboard could not be told from nothing copied.
  const text = nodes.map(cardText).filter((t) => t.trim()).join("\n\n") || "Canvas card";
  const before = clip, mine = clip = { text, nodes, edges };
  return { text, forget: () => { if (clip === mine) clip = before; } };
}

/** The copied cards, if `text` (what the clipboard holds now) is theirs. */
export const clipFor = (text: string): CanvasClip | null => clip && plain(clip.text) === plain(text) ? clip : null;

/**
 * The copied cards as new ones, their box centred on `at` (or starting there, `atStart`), with new
 * ids. A box that would land exactly on another card moves down and right, so pasting twice shows two.
 */
export function placeClip(from: Pick<CanvasClip, "nodes" | "edges">, at: { x: number; y: number; atStart?: boolean }, taken: readonly Pick<CanvasNode, "x" | "y">[]): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const { nodes, edges } = structuredClone({ nodes: from.nodes, edges: from.edges });
  const left = Math.min(...nodes.map((n) => n.x)), top = Math.min(...nodes.map((n) => n.y));
  const width = Math.max(...nodes.map((n) => n.x + n.width)) - left, height = Math.max(...nodes.map((n) => n.y + n.height)) - top;
  let dx = Math.round(at.x - (at.atStart ? 0 : width / 2)) - left, dy = Math.round(at.y - (at.atStart ? 0 : height / 2)) - top;
  const used = new Set(taken.map((n) => `${n.x},${n.y}`));
  while (nodes.some((n) => used.has(`${n.x + dx},${n.y + dy}`))) { dx += 20; dy += 20; }
  const ids = new Map(nodes.map((n) => [n.id, newId()]));
  for (const n of nodes) { n.id = ids.get(n.id)!; n.x += dx; n.y += dy; }
  for (const e of edges) { e.id = newId(); e.fromNode = ids.get(e.fromNode)!; e.toNode = ids.get(e.toNode)!; }
  return { nodes, edges };
}
