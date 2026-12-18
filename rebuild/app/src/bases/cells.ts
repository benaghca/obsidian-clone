import { Text } from "@codemirror/state";
import { api } from "../api";
import { writeVaultNote } from "../vaultWrite";
import { TRACKED_EDIT, trackWork } from "../editGate";
import { fileName } from "../paths";
import { addProperty, asType, fits, readFrontmatter, setValue, type Property, type PropertyType } from "../editor/frontmatter";
import { propertyValue } from "../editor/properties";
import { h } from "../shell/dom";
import { whereFromEvent, type Group } from "../tabs";
import type { Workspace } from "../workspace";
import { noteKey } from "./model";

/**
 * Every cell's write to a note, in turn: each reads the note (or its open document) only once the one
 * before has written, so two cells of a row left at once (a date's day, then the row's checkbox) don't
 * both edit the text read before either, the later write undoing the other (S1208 RY review r24).
 */
const turns = new Map<string, Promise<void>>();
function inTurn(path: string, job: () => Promise<void>): Promise<void> {
  const run = (turns.get(path) ?? Promise.resolve()).then(job);
  const done = run.catch(() => {});
  turns.set(path, done);
  void done.then(() => { if (turns.get(path) === done) turns.delete(path); });
  return run;
}

/** Use the Properties writer against the current document; preserve unsaved edits. */
async function setCell(ws: Workspace, path: string, key: string, type: PropertyType, value: Property["value"]) {
  const doc = ws.editors.doc(path) ?? Text.of((await api.readNote(path)).split("\n"));
  const fm = readFrontmatter(doc);
  if (fm && !fm.props) throw Error("This note's frontmatter cannot be edited safely");
  const p = fm?.props?.find(p => p.key === key);
  if (p && p.type === type && JSON.stringify(p.value) === JSON.stringify(value)) return;
  const changes = p ? setValue(fm!, p, value, type) : addProperty(fm, key, type, value);
  // Tracked work (cellEditor): a closing window's shut gate lets the edit through, and one refused anyway
  // is reported, not dropped (S1208 RY review r23).
  if (ws.editors.isLoaded(path)) {
    if (!ws.editors.change(path, { changes, userEvent: `${TRACKED_EDIT}.property`, scrollIntoView: false })) throw Error(`Could not change ${fileName(path)}`);
  } else { await writeVaultNote(path, doc.replace(changes.from, changes.to, Text.of(changes.insert.split("\n"))).toString(), () => ws.vault.written(path)); }
}
const LINK = /!?\[\[([^\]|#\n]*)(#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/g;

/**
 * A text value's [[links]] drawn as links while its field isn't being edited, as Obsidian shows
 * them. Each is written in the row's note, so it resolves from there for its look, a click or
 * Enter (a missing note is created as a clicked wikilink's is) and Ctrl+hover. A primary click
 * beside the links edits the text as written. The file keeps the text as it is.
 */
function linkedText(ws: Workspace, group: Group, from: string, box: HTMLElement) {
  const field = box.querySelector<HTMLElement>(".property-text");
  if (!field) return;
  const shown = h("div", { class: "bases-link-text", "data-link-from": from });
  let drawn: string | null = null;
  // Only when the text changed: a redraw would drop a link that has just taken focus.
  const draw = () => {
    const text = field.textContent ?? "";
    if (text === drawn) return;
    drawn = text;
    const parts: (string | HTMLElement)[] = [];
    let at = 0;
    for (const m of text.matchAll(LINK)) {
      const [, raw, sub = "", alias] = m;
      const name = raw.trim(), path = name ? ws.resolve(name, from) : from, target = `${name}${sub}`;
      const link = h("a", { class: path ? "internal-link" : "internal-link is-unresolved", "data-href": target },
        alias ?? (sub ? `${name}${name ? " > " : ""}${sub.slice(1)}` : name));
      link.href = path ?? name; // an anchor with an address: Tab reaches it, Enter follows it
      link.draggable = false;
      const open = (e: MouseEvent) => { e.preventDefault(); void ws.openLink(target, e.button === 1 ? "tab" : whereFromEvent(e), group, from); };
      link.addEventListener("click", open);
      link.addEventListener("auxclick", (e) => e.button === 1 && open(e));
      parts.push(text.slice(at, m.index), link);
      at = m.index + m[0].length;
    }
    box.classList.toggle("has-links", parts.length > 0);
    shown.replaceChildren(...parts, text.slice(at));
  };
  shown.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("a")) return;
    e.preventDefault();
    field.focus();
    getSelection()?.selectAllChildren(field);
    getSelection()?.collapseToEnd();
  });
  field.addEventListener("focus", () => box.classList.add("is-editing"));
  field.addEventListener("blur", () => { box.classList.remove("is-editing"); draw(); });
  draw();
  field.before(shown);
}

export function cellEditor(ws: Workspace, group: Group, path: string, key: string, kind: PropertyType, prop: Property | undefined, changed: () => void, error: (e: unknown) => void) {
  key = noteKey(key);
  const p: Property = prop ?? { key, type: kind, value: ["tags", "list", "aliases"].includes(kind) ? [] : kind === "checkbox" ? false : "", line: 0, count: 0 };
  const type = fits(p, kind) ? kind : p.type;
  let value = fits(p, kind) ? asType(p, kind) : p.value;
  // Serialize rapid checkbox/list edits, reading the latest text for each write.
  let writing = Promise.resolve();
  const view = ws.editors.viewOf(group);
  const commit = (next: Property["value"], part: string) => {
    // Accepted: until it is written (after the row's note is read, if it isn't open), a close waits for it
    // and counts it as unsaved. A date is committed when its field is left, which a close's own blur can
    // be (S1208 RY review r23).
    const untrack = trackWork(`“${key}” in ${fileName(path)}`, "save");
    writing = writing.then(() => inTurn(path, () => setCell(ws, path, key, type, next))).then(async () => {
      if (part === "add" && el.isConnected) {
        const doc = ws.editors.doc(path) ?? Text.of((await api.readNote(path)).split("\n"));
        const latest = readFrontmatter(doc)?.props?.find(p => p.key === key);
        if (latest) {
          const focused = el.contains(document.activeElement); value = latest.value;
          el.replaceChildren(...propertyValue(view, { ...latest, type }, commit).childNodes);
          if (focused) el.querySelector<HTMLElement>('[data-part="add"]')?.focus();
        }
      }
      changed();
    }).catch(error).finally(untrack);
  };
  const el = propertyValue(view, { ...p, type, value }, commit);
  el.classList.toggle("is-empty", value === "" || value === null);
  if (type === "text") linkedText(ws, group, path, el);
  el.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      const target = e.target as HTMLElement;
      if (target instanceof HTMLInputElement) target.select(); else if (target.isContentEditable) getSelection()?.selectAllChildren(target);
      e.preventDefault(); e.stopPropagation();
    }
    if (e.key === "Escape") {
      const input = e.target as HTMLElement;
      if (input instanceof HTMLInputElement) input.value = String(value); else if (input.isContentEditable) input.textContent = input.dataset.part === "add" ? "" : String(value);
      (el.closest("td") as HTMLElement)?.focus();
    }
  }, true);
  return el;
}
