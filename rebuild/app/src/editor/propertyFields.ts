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
// As in the editor (syntax.ts), a "[" or a newline before the closing "]]" means no link
// there, so "[[unfinished and [[Target]]" links only Target.
const WIKILINK = /(?<!!)\[\[([^[\]|\n]*)(?:\|([^[\]\n]*))?\]\]/g;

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
 * Leaving without a change, or with Escape, writes nothing: the value as
 * written (a quoted YAML string may hold a newline) is never rewritten. An
 * edit is saved as typed, so the value's own line breaks and spaces stay.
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
  let cancelled = false;
  /** Where each shown node is in the text as written (a link: the whole [[...]]). */
  const places = new Map<Node, { from: number; to: number; link: boolean }>();
  let caretAt: number | null = null;
  const show = () => {
    editing = false;
    el.removeAttribute("contenteditable");
    // Focusable by a click or the row's Enter (which start editing), not by Tab, so Tab lands on the links.
    el.tabIndex = -1;
    places.clear();
    let at = 0;
    const part = (node: Node, from: number, to: number, link = false) => (places.set(node, { from, to, link }), node);
    const nodes: Node[] = [];
    for (const l of links) {
      if (l.from > at) nodes.push(part(document.createTextNode(text.slice(at, l.from)), at, l.from));
      const a = h("span", { class: "property-link", tabindex: "0", role: "link", "data-href": l.target }, l.label);
      a.addEventListener("click", (e) => (e.preventDefault(), open!(l.target, e.ctrlKey || e.metaKey)));
      a.addEventListener("auxclick", (e) => e.button === 1 && (e.preventDefault(), open!(l.target, true)));
      a.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        e.stopPropagation();
        open!(l.target, e.ctrlKey || e.metaKey);
      });
      nodes.push(part(a, l.from, l.to, true));
      at = l.to;
    }
    if (at < text.length) nodes.push(part(document.createTextNode(text.slice(at)), at, text.length));
    el.replaceChildren(...nodes);
  };
  /**
   * The place in the text as written under a point of the shown value. The
   * browser names a link's label text (or the link itself) for a press on or
   * beside a link, or a boundary between parts; inside a link the nearer end
   * of its [[...]] is the place, so the caret never lands inside the brackets.
   */
  const offsetAt = (x: number, y: number): number => {
    // A press in the field's padding above or below the text hit-tests on the nearest line,
    // as it would in the text itself (the browser alone answers "start of the field").
    const all = document.createRange();
    all.selectNodeContents(el);
    const lines = [...all.getClientRects()];
    if (lines.length) {
      const top = Math.min(...lines.map((l) => l.top));
      const bottom = Math.max(...lines.map((l) => l.bottom));
      y = Math.min(Math.max(y, top + 1), bottom - 1);
    }
    const r = document.caretRangeFromPoint?.(x, y);
    let node: Node | null = r?.startContainer ?? null;
    if (!r || !node) return text.length;
    if (node === el) {
      const child = el.childNodes[r.startOffset];
      return child ? (places.get(child)?.from ?? text.length) : text.length;
    }
    let place = places.get(node);
    const hit = node;
    while (!place && node.parentNode && node.parentNode !== el) {
      node = node.parentNode;
      place = places.get(node);
    }
    if (!place) return text.length;
    if (!place.link) return place.from + r.startOffset;
    const length = hit.nodeType === Node.TEXT_NODE ? (hit.textContent ?? "").length : hit.childNodes.length;
    return r.startOffset * 2 < length || (r.startOffset === 0 && length === 0) ? place.from : place.to;
  };
  if (links.length) {
    show();
    el.addEventListener("mousedown", (e) => {
      if (editing || (e.target as Element).closest?.(".property-link")) return;
      // Only a primary press edits; a right press leaves the value shown for the property menu.
      e.preventDefault();
      if (e.button !== 0) return;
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
      if (e.key === "Escape") {
        cancelled = true;
        el.textContent = text;
      }
      leave(el);
    }
  });
  // A cancel only covers the leave it started (a field Escape does not leave can be typed in again).
  el.addEventListener("input", () => (cancelled = false));
  el.addEventListener("blur", () => {
    if (!editing) return;
    const raw = el.textContent!;
    const skip = cancelled || raw === text;
    cancelled = false;
    if (links.length) show();
    // Saved as typed: a line break the value already has (a quoted "...\n..." string) and the
    // spaces beside it stay, and the writer encodes it again (frontmatter.ts yamlString).
    if (!skip) commit(raw);
  });
  // New text comes in on one line, as typed text does (Enter leaves the field): a pasted
  // line break becomes a space. Through insertText, so the paste stays on the undo stack.
  // What the field should read afterwards is worked out first, from the selection clamped
  // to the field; unless the command leaves exactly that (it may refuse, throw, report
  // success without inserting, or change something else), the field is given that text.
  el.addEventListener("paste", (e) => {
    const pasted = e.clipboardData?.getData("text/plain");
    if (!editing || pasted === undefined || !/[\r\n]/.test(pasted)) return;
    e.preventDefault();
    const line = pasted.replace(/\s*[\r\n]+\s*/g, " ");
    const before = el.textContent ?? "";
    const [from, to] = selectedOffsets(el, before.length);
    const expected = before.slice(0, from) + line + before.slice(to);
    if (document.activeElement === el) {
      select(el, from, to);
      try {
        document.execCommand("insertText", false, line);
      } catch {
        // Refused: the field is checked below either way.
      }
    }
    const end = from + line.length;
    const after = el.textContent ?? "";
    // The command's own result stands when it is exactly the expected text, or when it changed
    // the field and differs only by no-break spaces inside the pasted span (how a browser keeps
    // a typed space in a no-wrap cell). Anything else, a no-op included, gets the expected text.
    const kept =
      after === expected ||
      (after !== before &&
        after.length === expected.length &&
        after.slice(0, from) === before.slice(0, from) &&
        after.slice(end) === before.slice(to) &&
        after.slice(from, end).replace(/\u00a0/g, " ") === line);
    if (!kept) el.textContent = expected;
    // The caret goes after the paste, also when the text was already there (a selection
    // replaced by the same text stays unselected, so the next key types after it).
    select(el, end, end);
    if (!kept) el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: line }));
  });
  return el;
}

/** The selection as text offsets in `el`, clamped to it (its end without a selection). */
function selectedOffsets(el: HTMLElement, length: number): [number, number] {
  const sel = getSelection();
  if (!sel?.rangeCount) return [length, length];
  const r = sel.getRangeAt(0);
  const at = (node: Node, offset: number) => {
    const field = document.createRange();
    field.selectNodeContents(el);
    const side = field.comparePoint(node, offset);
    if (side !== 0) return side < 0 ? 0 : length;
    field.setEnd(node, offset);
    return field.toString().length;
  };
  return [at(r.startContainer, r.startOffset), at(r.endContainer, r.endOffset)];
}

/** Select the text from `from` to `to` in `el`. */
function select(el: HTMLElement, from: number, to: number) {
  const point = (offset: number): [Node, number] => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const size = n.textContent!.length;
      if (offset <= size) return [n, offset];
      offset -= size;
    }
    return [el, el.childNodes.length];
  };
  const range = document.createRange();
  range.setStart(...point(from));
  range.setEnd(...point(to));
  const sel = getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}
