// The Properties block's parts that aren't the block itself: each type's
// icon and name, the "Property type" submenu (the row icon's menu and the
// All properties view share it), and the two fields a row is made of, a
// name field and a one-line text field, which commit on Enter or when left
// and suggest what the vault already has (shell/suggest.ts).

import { h } from "../shell/dom";
import type { IconName } from "../shell/icons";
import type { MenuItems } from "../shell/menu";
import { suggest, type SuggestItem } from "../shell/suggest";
import { CHOOSABLE_TYPES, fixedType, type PropertyType } from "./frontmatter";
import type { PropertyHost } from "./host";

export const TYPE_ICONS: Record<PropertyType, IconName> = {
  text: "text-align-start",
  list: "list",
  number: "binary",
  checkbox: "square-check-big",
  date: "calendar",
  datetime: "clock",
  tags: "tags",
  aliases: "forward",
  unknown: "file-question-mark",
};

export const TYPE_NAMES: Record<PropertyType, string> = {
  text: "Text",
  list: "List",
  number: "Number",
  checkbox: "Checkbox",
  date: "Date",
  datetime: "Date & time",
  tags: "Tags",
  aliases: "Aliases",
  unknown: "Unknown",
};

/** The "Property type" submenu for a name (the row icon's menu, and the All properties view's). */
export function typeItems(key: string, inferred: PropertyType, vault: PropertyHost | null): MenuItems {
  const fixed = fixedType(key);
  const chosen = vault?.typeOf(key) ?? null;
  // Tags, aliases and cssclasses have their own type: the menu shows it, every item disabled.
  const types = fixed ? [...new Set([...CHOOSABLE_TYPES, fixed])].sort((a, b) => TYPE_NAMES[a].localeCompare(TYPE_NAMES[b])) : CHOOSABLE_TYPES;
  return [
    !fixed && { title: `Automatic (${TYPE_NAMES[inferred]})`, icon: "loader", checked: !chosen, disabled: !vault, action: () => vault?.setType(key, null) },
    ...types.map((t) => ({ title: TYPE_NAMES[t], icon: TYPE_ICONS[t], checked: chosen === t, disabled: !!fixed || !vault, action: () => vault?.setType(key, t) })),
  ];
}

/** A key field, suggesting the vault's names: written on Enter or when left; Escape gives the old key back. */
export function keyInput(key: string, names: () => Promise<SuggestItem[]>, commit: (key: string) => void) {
  const input = h("input", { class: "property-key-input", value: key, "data-part": "key", "aria-label": key || "New property" });
  suggest(input, {
    className: "mod-property-key",
    items: names,
    choose: (item) => {
      input.value = item.text;
      finish();
    },
  });
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    commit(input.value.trim());
    done = false;
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      finish();
    } else if (e.key === "Escape") {
      e.preventDefault();
      input.value = key;
      finish();
    }
  });
  input.addEventListener("blur", finish);
  return input;
}

/** A [[wikilink]] in a text value: where it is written, what it opens and what it shows. */
export interface TextLink {
  from: number;
  to: number;
  target: string;
  label: string;
}

// Not an ![[embed]]. The target may carry #heading or #^block, then an optional |alias.
const WIKILINK = /(?<!!)\[\[([^\]|\n]*)(?:\|([^\]\n]*))?\]\]/g;

/** The [[links]] in a text value, in order. Empty and unclosed ones stay text. */
export function textLinks(text: string): TextLink[] {
  const found: TextLink[] = [];
  for (const m of text.matchAll(WIKILINK)) {
    const target = m[1].trim();
    if (!target) continue;
    const hash = target.indexOf("#");
    const note = (hash < 0 ? target : target.slice(0, hash)).trim();
    const sub = hash < 0 ? "" : target.slice(hash + 1).trim();
    const label = m[2]?.trim() || (note && sub ? `${note} > ${sub}` : note || sub);
    found.push({ from: m.index, to: m.index + m[0].length, target, label });
  }
  return found;
}

/**
 * A one-line text field (a plain-text editable span): `commit` on Enter or
 * when left, Escape undoes. It suggests `values` (a pick commits it, or goes
 * to `choose`).
 *
 * With `open`, a value that has [[links]] shows them as links while it is not
 * being edited: a click (or Enter on one reached with Tab) follows it, and
 * Ctrl+hover previews it (shell/hoverPreview.ts reads `data-href`). A click
 * beside them, Enter on the row, or any other focus edits the text as
 * written, caret where it was clicked; leaving it shows the links again.
 */
export function editable(
  text: string,
  commit: (text: string) => void,
  leave: (el: HTMLElement) => void,
  values: () => Promise<SuggestItem[]>,
  choose?: (item: SuggestItem) => void,
  open?: (target: string, newTab: boolean) => void,
) {
  const el = h("div", { class: "property-text", contenteditable: "plaintext-only", "data-part": "value" }, text);
  const links = open ? textLinks(text) : [];
  let editing = true;
  /** Where each shown node starts in the text as written. */
  const starts = new Map<Node, number>();
  let caretAt: number | null = null;
  const show = () => {
    editing = false;
    el.removeAttribute("contenteditable");
    // Focusable by a click or the row's Enter (which start editing), not by Tab, so Tab lands on the links.
    el.tabIndex = -1;
    starts.clear();
    let at = 0;
    const part = (node: Node, from: number) => (starts.set(node, from), node);
    const nodes: Node[] = [];
    for (const l of links) {
      if (l.from > at) nodes.push(part(document.createTextNode(text.slice(at, l.from)), at));
      const a = h("span", { class: "property-link", tabindex: "0", role: "link", "data-href": l.target }, l.label);
      a.addEventListener("click", (e) => (e.preventDefault(), open!(l.target, e.ctrlKey || e.metaKey)));
      a.addEventListener("auxclick", (e) => e.button === 1 && (e.preventDefault(), open!(l.target, true)));
      a.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        e.stopPropagation();
        open!(l.target, e.ctrlKey || e.metaKey);
      });
      nodes.push(part(a, l.to));
      at = l.to;
    }
    if (at < text.length) nodes.push(part(document.createTextNode(text.slice(at)), at));
    el.replaceChildren(...nodes);
  };
  /** The place in the text as written under a point of the shown value. */
  const offsetAt = (x: number, y: number): number => {
    const r = document.caretRangeFromPoint?.(x, y);
    const node = r?.startContainer;
    if (!r || !node) return text.length;
    if (node === el) {
      const child = el.childNodes[r.startOffset];
      return child ? (starts.get(child) ?? text.length) : text.length;
    }
    const start = starts.get(node);
    return start === undefined ? text.length : node.nodeType === Node.TEXT_NODE ? start + r.startOffset : start;
  };
  if (links.length) {
    show();
    el.addEventListener("mousedown", (e) => {
      if (editing || e.button !== 0 || (e.target as Element).closest?.(".property-link")) return;
      e.preventDefault();
      caretAt = offsetAt(e.clientX, e.clientY);
      el.focus();
    });
    // Before suggest's own focus listener, so it reads the text as written.
    el.addEventListener("focus", () => {
      if (editing) return;
      editing = true;
      el.contentEditable = "plaintext-only";
      el.removeAttribute("tabindex");
      el.textContent = text;
      const at = Math.min(caretAt ?? text.length, text.length);
      caretAt = null;
      if (el.firstChild) getSelection()?.collapse(el.firstChild, at);
    });
  }
  suggest(el, {
    className: "mod-property-value",
    items: values,
    selectEmpty: !choose,
    choose:
      choose ??
      ((item) => {
        el.textContent = item.text;
        leave(el);
      }),
  });
  el.addEventListener("keydown", (e) => {
    if (!editing) return;
    if (e.key === "Enter" || e.key === "Escape") {
      e.preventDefault();
      if (e.key === "Escape") el.textContent = text;
      leave(el);
    }
  });
  el.addEventListener("blur", () => {
    if (!editing) return;
    const next = el.textContent!.replace(/\s*\n\s*/g, " ");
    if (links.length) show();
    if (next !== text) commit(next);
  });
  return el;
}
