import { Text } from "@codemirror/state";
import { api } from "../api";
import { authoritativeNote, onHandoffRetarget, writeVaultNote } from "../vaultWrite";
import { backendRoot, onBackendRootChange, sourceVault } from "../vaultRoot";
import { TRACKED_EDIT, trackWork } from "../editGate";
import { fileName } from "../paths";
import { addProperty, asType, fits, readFrontmatter, setValue, type Property, type PropertyType } from "../editor/frontmatter";
import { propertyValue } from "../editor/properties";
import { h } from "../shell/dom";
import { whereFromEvent, type Group } from "../tabs";
import type { Workspace } from "../workspace";
import { noteKey } from "./model";

/**
 * Where a cell's write goes: the vault it was accepted in, and its note's path, which follows a move of
 * the note while the write waits (the queue's retarget, the same turn the rename's hold is released).
 */
export type CellTarget = { vault: string; path: string };
const waiting = new Set<CellTarget>();

/** A cell's write accepted now, for `path`: call `writeCell` with it (S1208 RY review r25). */
export function cellTarget(path: string, vault = sourceVault()): CellTarget {
  const target = { vault, path };
  waiting.add(target);
  return target;
}

/**
 * Every cell's write to a note, in turn: each starts only once the one before has written or been
 * queued, so two cells of a row left at once (a date's day, then the row's checkbox) don't both edit
 * the text read before either, the later write undoing the other (S1208 RY review r24).
 */
const turns = new Map<string, Promise<void>>();
const turnKey = (vault: string, path: string) => `${vault}\0${path}`;
onHandoffRetarget((vault, under, swap) => {
  for (const target of waiting) if (target.vault === vault && under(target.path)) target.path = swap(target.path);
  for (const [key, turn] of [...turns]) {
    const path = key.slice(key.indexOf("\0") + 1);
    if (!key.startsWith(`${vault}\0`) || !under(path)) continue;
    turns.delete(key);
    const to = turnKey(vault, swap(path)), there = turns.get(to);
    turns.set(to, there ? Promise.all([there, turn]).then(() => {}) : turn);
  }
});

/** Write one cell's value into its note, in turn with the note's other cell writes. */
export function writeCell(ws: Workspace, target: CellTarget, key: string, type: PropertyType, value: Property["value"]): Promise<void> {
  const at = turnKey(target.vault, target.path);
  const run = (turns.get(at) ?? Promise.resolve()).then(() => setCell(ws, target, key, type, value));
  const done = run.catch(() => {});
  turns.set(at, done);
  void done.then(() => {
    waiting.delete(target);
    for (const [k, turn] of turns) if (turn === done) turns.delete(k);
  });
  return run;
}

/**
 * A note's text in the target's vault: what its queue still holds for it, else the note read from there.
 * A read the backend refuses because it now serves another vault (a switch under way) is tried again
 * once it serves this one again (the switch rolled back; it refuses to go on while this work is
 * pending): the accepted edit is applied then, not dropped.
 */
async function noteText(target: CellTarget): Promise<string> {
  for (;;) {
    const queued = authoritativeNote(target.vault, target.path);
    if (queued !== undefined) return queued;
    try {
      return await api.readNote(target.path, target.vault);
    } catch (err) {
      if (!String(err instanceof Error ? err.message : err).includes("different vault")) throw err;
      await new Promise<void>((resolve) => {
        const off = onBackendRootChange(() => { if (backendRoot() === target.vault) { off(); resolve(); } });
      });
    }
  }
}

/**
 * Use the Properties writer against the current document; preserve unsaved edits. A note not open is
 * edited from the text its vault's queue still holds for it, if any (a write queued while a vault switch
 * or a rename holds it, so not on disk yet), else from the note read from that vault: never from another
 * vault the backend has moved to meanwhile, which refuses the read (S1208 RY review r25).
 */
async function setCell(ws: Workspace, target: CellTarget, key: string, type: PropertyType, value: Property["value"]) {
  const doc = ws.editors.doc(target.path) ?? Text.of((await noteText(target)).split("\n"));
  const path = target.path;
  const fm = readFrontmatter(doc);
  if (fm && !fm.props) throw Error("This note's frontmatter cannot be edited safely");
  const p = fm?.props?.find(p => p.key === key);
  if (p && p.type === type && JSON.stringify(p.value) === JSON.stringify(value)) return;
  const changes = p ? setValue(fm!, p, value, type) : addProperty(fm, key, type, value);
  // Tracked work (cellEditor): a closing window's shut gate lets the edit through, and one refused anyway
  // is reported, not dropped (S1208 RY review r23).
  if (ws.editors.isLoaded(path)) {
    if (!ws.editors.change(path, { changes, userEvent: `${TRACKED_EDIT}.property`, scrollIntoView: false })) throw Error(`Could not change ${fileName(path)}`);
  } else { await writeVaultNote(path, doc.replace(changes.from, changes.to, Text.of(changes.insert.split("\n"))).toString(), () => ws.vault.written(path), undefined, target.vault); }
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
    const target = cellTarget(path);
    writing = writing.then(() => writeCell(ws, target, key, type, next)).then(async () => {
      if (part === "add" && el.isConnected) {
        const doc = ws.editors.doc(path) ?? Text.of((await noteText({ vault: target.vault, path })).split("\n"));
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
