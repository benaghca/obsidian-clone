import { createNote, fileSettings } from "../fileOps";
import { h } from "../shell/dom";
import { whereFromEvent, type Group, type Tab } from "../tabs";
import type { Workspace } from "../workspace";
import { shownItems, type Value } from "./expression";
import { newNotePath } from "./linkPath";
import { baseNotice } from "./notice";

const LINK = /!?\[\[([^\]|#\n]*)(#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/g;

/** The most items a card draws of one list: as many as a formula may give at one level. */
const MAX_LEAVES = 10_000;

/** The non-empty items of a list at every nesting level, as strings: a link is never drawn across two items. */
export function leaves(value: Value, most = MAX_LEAVES): string[] {
  const out: Value[] = [];
  let seen = 0;
  const add = (item: Value, depth: number): boolean => {
    if (++seen > most * 2 || out.length >= most || depth > 50) return false;
    if (Array.isArray(item)) return item.every((inner) => add(inner, depth + 1));
    if (item !== null && item !== "") out.push(item);
    return true;
  };
  return add(value, 0) ? shownItems(out) : ["#ERROR: Formula value is too large"];
}

/**
 * Open a row's link. The note is looked up from the row's note, at the click, and opened by the path
 * found, so the target does not go through the link resolver a second time (which decodes percent
 * escapes and resolves from the active pane's note). A link to no note creates one at `newNotePath`;
 * when there is no valid path, or the vault refuses the new note, a notice says so.
 */
async function follow(ws: Workspace, group: Group, from: string, name: string, sub: string, where: Parameters<Workspace["openLink"]>[1]) {
  let path = name ? ws.resolve(name, from) : from;
  if (!path) {
    const file = newNotePath(name, from, fileSettings.newNoteFolder());
    if (!file) return baseNotice(`Can't make a note for “${name}”.`);
    try {
      path = (await createNote(ws, file)).path;
    } catch {
      return baseNotice(`Couldn't create “${file}”.`);
    }
  }
  const shows = (tab: Tab) => tab.path === path || tab.viewFile === path;
  const before = ws.active, shown = before.path ?? before.viewFile;
  try {
    await ws.open(path, { where, heading: sub ? sub.slice(1) : undefined, group });
  } catch {
    return baseNotice(`Couldn't open “${path}”.`);
  }
  // `open` returns quietly when the note can't be loaded (it was removed after the lookup), and leaves
  // the tab as it was. The note being open in some background tab does not make this open work. A later
  // navigation that changed the tab means this one was replaced on purpose: no notice for that.
  const now = ws.active;
  if (!shows(now) && now === before && (now.path ?? now.viewFile) === shown) baseNotice(`Couldn't open “${path}”.`);
}

/**
 * A property's text with its [[links]] drawn as links, for the cards, list and Kanban views (the table
 * has its own cell). A click on a link opens the note, resolved from the row's note `from`; the link is
 * an anchor, so Tab reaches it and Enter follows it. A link to a note has `data-preview-path` (the path,
 * with `%` and `#` escaped so the preview's resolver reads it back as the same file; `data-preview-link`
 * says so, as the paths in the side panels are literal), which gives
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
    const link = h("a", { class: path ? "internal-link" : "internal-link is-unresolved", "data-preview-path": path ? `${path.replace(/%/g, "%25").replace(/#/g, "%23")}${sub}` : undefined, "data-preview-link": path ? "" : undefined, tabindex: String(tabIndex) }, alias ?? (sub ? `${name}${name ? " > " : ""}${sub.slice(1)}` : name));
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
