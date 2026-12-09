import { h } from "../shell/dom";
import { whereFromEvent, type Group } from "../tabs";
import type { Workspace } from "../workspace";

const LINK = /!?\[\[([^\]|#\n]*)(#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/g;

/**
 * A property's text with its [[links]] drawn as links, for the cards, list and Kanban views (the table
 * has its own cell). A click on a link opens the note, resolved from the row's note `from`; the link is
 * an anchor, so Tab reaches it and Enter follows it, and its `data-href` gives Ctrl+hover the page
 * preview. The text and the file keep the links as written. `tabIndex` lets a view with one tab stop
 * (Kanban) take its links out of the tab order.
 */
export function linkNodes(ws: Workspace, group: Group, from: string, text: string, tabIndex = 0): (string | HTMLElement)[] {
  if (!text.includes("[[")) return [text];
  const parts: (string | HTMLElement)[] = [];
  let at = 0;
  for (const m of text.matchAll(LINK)) {
    const [, raw, sub = "", alias] = m;
    const name = raw.trim(), path = name ? ws.resolve(name, from) : from, href = `${path ?? name}${sub}`;
    const link = h("a", { class: path ? "internal-link" : "internal-link is-unresolved", "data-href": href, tabindex: String(tabIndex) }, alias ?? (sub ? `${name}${name ? " > " : ""}${sub.slice(1)}` : name));
    link.setAttribute("href", href);
    const open = (e: MouseEvent) => { e.preventDefault(); void ws.openLink(href, e.button === 1 ? "tab" : whereFromEvent(e), group); };
    link.addEventListener("click", open);
    link.addEventListener("auxclick", (e) => e.button === 1 && open(e));
    if (m.index > at) parts.push(text.slice(at, m.index));
    parts.push(link);
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}
