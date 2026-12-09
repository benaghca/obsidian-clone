import { createNote, fileSettings } from "../fileOps";
import { markdownURL } from "../links/internal";
import { fileName, isNoteFile, parentDir } from "../paths";
import { h } from "../shell/dom";
import { whereFromEvent, type Group } from "../tabs";
import type { Workspace } from "../workspace";
import type { Value } from "./expression";

const LINK = /!?\[\[([^\]|#\n]*)(#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/g;

/** A link target as the vault resolver reads it: Markdown escapes removed, percent escapes decoded once. */
function decoded(name: string): string {
  const text = markdownURL(name.trim());
  try {
    return /%[0-9a-f]{2}/i.test(text) ? decodeURIComponent(text) : text;
  } catch {
    return text;
  }
}

/** The non-empty items of a list at every nesting level, as strings: a link is never drawn across two items. */
export function leaves(value: Value, depth = 0): string[] {
  if (value === null || value === "") return [];
  if (!Array.isArray(value) || depth > 50) return [String(value)];
  return value.flatMap((item) => leaves(item, depth + 1));
}

/** "a/b" + "../c/./d" as "a/c/d"; null when it climbs out of the vault. */
function joinRelative(dir: string, rel: string): string | null {
  const out = dir ? dir.split("/") : [];
  for (const part of rel.split("/")) {
    if (!part || part === ".") continue;
    if (part !== "..") out.push(part);
    else if (!out.pop()) return null;
  }
  return out.join("/");
}

/**
 * Open a row's link. The note is looked up from the row's note, at the click, and opened by the path
 * found, so the target does not go through the link resolver a second time (which decodes percent
 * escapes and resolves from the active pane's note). A link to no note creates one beside the row's note
 * when the link is relative, and where `openLink` would put it otherwise. The new note is named from the
 * target decoded the way the resolver decodes it, so the link finds it afterwards.
 */
async function follow(ws: Workspace, group: Group, from: string, name: string, sub: string, where: Parameters<Workspace["openLink"]>[1]) {
  let path = name ? ws.resolve(name, from) : from;
  if (!path) {
    let file = decoded(name);
    if (isNoteFile(file)) file = file.slice(0, -3);
    else if (fileName(file).toLowerCase() === ".md") return;
    if (/^\.\.?\//.test(file)) {
      const joined = joinRelative(parentDir(from), file);
      if (!joined) return;
      file = joined;
    } else if (!file.includes("/")) {
      const folder = fileSettings.newNoteFolder();
      file = folder ? `${folder}/${file}` : file;
    }
    path = (await createNote(ws, `${file}.md`)).path;
  }
  await ws.open(path, { where, heading: sub ? sub.slice(1) : undefined, group });
}

/**
 * A property's text with its [[links]] drawn as links, for the cards, list and Kanban views (the table
 * has its own cell). A click on a link opens the note, resolved from the row's note `from`; the link is
 * an anchor, so Tab reaches it and Enter follows it. A link to a note has `data-preview-path` (the path,
 * with `%` and `#` escaped so the preview's resolver reads it back as the same file), which gives
 * Ctrl+hover the page preview; a link to no note has none, so no other note is previewed in its place.
 * It is not `data-href`: inside a Base embedded in a note, Live Preview takes mouse events on a
 * `[data-href]` for its own link handling, moves the caret into the block and redraws it as source,
 * and the click is lost. The text and the file keep the links as written. `tabIndex` lets a view with
 * one tab stop (Kanban) take its links out of the tab order.
 */
export function linkNodes(ws: Workspace, group: Group, from: string, text: string, tabIndex = 0): (string | HTMLElement)[] {
  if (!text.includes("[[")) return [text];
  const parts: (string | HTMLElement)[] = [];
  let at = 0;
  for (const m of text.matchAll(LINK)) {
    const [, raw, sub = "", alias] = m;
    const name = raw.trim(), path = name ? ws.resolve(name, from) : from;
    const link = h("a", { class: path ? "internal-link" : "internal-link is-unresolved", "data-preview-path": path ? `${path.replace(/%/g, "%25").replace(/#/g, "%23")}${sub}` : undefined, tabindex: String(tabIndex) }, alias ?? (sub ? `${name}${name ? " > " : ""}${sub.slice(1)}` : name));
    link.setAttribute("href", "#");
    const open = (e: MouseEvent) => { e.preventDefault(); void follow(ws, group, from, name, sub, e.button === 1 ? "tab" : whereFromEvent(e)); };
    link.addEventListener("click", open);
    link.addEventListener("auxclick", (e) => e.button === 1 && open(e));
    if (m.index > at) parts.push(text.slice(at, m.index));
    parts.push(link);
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}
