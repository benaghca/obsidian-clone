import { Text } from "@codemirror/state";
import { api } from "../api";
import { noteReplaying, onHandoffDiscard, onHandoffRetarget, pendingNote, writeNoteFrom, type PendingNote } from "../vaultWrite";
import { onBackendRootChange, sourceVault } from "../vaultRoot";
import { TRACKED_EDIT, trackWork } from "../editGate";
import { fileName } from "../paths";
import { addProperty, asType, fits, readFrontmatter, setValue, type Property, type PropertyType } from "../editor/frontmatter";
import { propertyValue } from "../editor/properties";
import { h } from "../shell/dom";
import { whereFromEvent, type Group } from "../tabs";
import type { Workspace } from "../workspace";
import { noteKey, propNamed } from "./model";

/**
 * Where a cell's write goes: the vault it was accepted in, and its note's path, which follows a move of
 * the note while the write waits (the queue's retarget, the same turn the rename's hold is released).
 * `deleted` once the note is deleted meanwhile: the write is then not made (S1208 RY review r29).
 */
export type CellTarget = { vault: string; path: string; deleted?: boolean };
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

onHandoffDiscard((vault, under) => {
  for (const target of waiting) if (target.vault === vault && under(target.path)) target.deleted = true;
});

/**
 * Each landed write's reconciling of this window's editor with the note (landed), by vault and path.
 * A cell's next write to the note waits for it, so it never edits an editor still holding the text
 * from before (S1208 RY review r29).
 */
const reconciling = new Map<string, Promise<void>>();
const same = (p: Property | undefined, type: PropertyType, value: Property["value"]) => !!p && p.type === type && JSON.stringify(p.value) === JSON.stringify(value);

/**
 * A cell's write landed with `text` at `path` (where the queue's replay wrote it: a move while it
 * waited changed it, S1208 RY review r30): the vault hears of it, and an editor of the note in this window
 * takes it as written, typing kept, with no read that could fail or come late (NoteEditors.wrote). One
 * that opened meanwhile may hold the text from before; a load still reading reads again (S1208 RY
 * review r28, r29).
 */
function landed(ws: Workspace, target: CellTarget, text: string, path: string): void {
  const at = turnKey(target.vault, path);
  ws.vault.written(path);
  const done = ws.editors.wrote(path, text).catch((err) => console.error(`Could not show the change to ${path}`, err));
  reconciling.set(at, done);
  void done.finally(() => { if (reconciling.get(at) === done) reconciling.delete(at); });
}

/**
 * Until no replay of the note is out (one moved there from another path included) and this window's
 * editor has taken what the last one left: a change made in an open editor before then could be saved
 * ahead of the replay, which would then write its older text over it (S1208 RY review r31). The caller
 * reads the target again after this, in the same turn as its change to an open editor.
 */
async function settledAt(target: CellTarget): Promise<void> {
  for (;;) {
    const out = noteReplaying(target.vault, target.path);
    if (out) {
      await out;
      continue;
    }
    const shown = reconciling.get(turnKey(target.vault, target.path));
    if (!shown) return;
    await shown;
    if (reconciling.get(turnKey(target.vault, target.path)) === shown) return;
  }
}

/** Write one cell's value into its note, in turn with the note's other cell writes. `key` is the property's name, not a column's ID. */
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
 * What a cell's write to a note that isn't open starts from, in the target's vault: what its queue still
 * holds for the note (a write a switch's seal or a rename's hold keeps from disk), with that write's
 * guards, if a later write hasn't passed it; else the note read from that vault, as the write's base.
 * A read the backend refuses because it serves another vault meanwhile (a switch under way) is tried
 * again: at once when this page's backend root changes, else after a pause that grows to 2s. A peer's
 * root never changes when the starter rolls back, and the refusal can come after it did, so no event
 * alone is waited for (S1208 RY review r25, r26). A replay of the note still out is waited for first: the
 * change is made to what it leaves, landed or back in the queue (S1208 RY review r28).
 */
async function noteStart(target: CellTarget): Promise<PendingNote> {
  for (let pause = 100; ; pause = Math.min(pause * 2, 2000)) {
    const out = noteReplaying(target.vault, target.path);
    if (out) {
      await out;
      continue;
    }
    const pending = pendingNote(target.vault, target.path);
    if (pending) return pending;
    try {
      const text = await api.readNote(target.path, target.vault);
      return { text, base: text };
    } catch (err) {
      if (!String(err instanceof Error ? err.message : err).includes("different vault")) throw err;
      await new Promise<void>((resolve) => {
        const done = () => { off(); clearTimeout(timer); resolve(); };
        const off = onBackendRootChange(done);
        const timer = setTimeout(done, pause);
      });
    }
  }
}

/**
 * Use the Properties writer against the current document; preserve unsaved edits. A note not open is
 * edited from noteStart's state: its queued record, whose place the change takes in the queue, or the
 * note as read, which the change is written over. Whenever that state is no longer the note's when the
 * change is committed (a replay, another writer or another window got there first), the cell's value
 * is set again on what is there now, never written from the older text (S1208 RY review r26 to r28).
 * The property itself is compared with the one the first try started from: changed meanwhile to another
 * value by someone else (another window, the same property), the cell's value isn't written over it,
 * and the conflict is reported (S1208 RY review r29). Once written, the note's editor in this window
 * takes it as written (landed); the next cell's write waits for that.
 */
async function setCell(ws: Workspace, target: CellTarget, key: string, type: PropertyType, value: Property["value"]) {
  let first: string | undefined;
  for (let tries = 0; ; tries++) {
    await settledAt(target);
    const open = () => ws.editors.isLoaded(target.path) ? ws.editors.doc(target.path) : undefined;
    const start = open() ? undefined : await noteStart(target);
    if (target.deleted) throw Error(`${fileName(target.path)} was deleted: “${key}” wasn't saved`);
    // Opened during the read: its editor's text, not the one read.
    const editing = open();
    const doc = editing ?? Text.of(start!.text.split("\n"));
    const path = target.path;
    const fm = readFrontmatter(doc);
    if (fm && !fm.props) throw Error("This note's frontmatter cannot be edited safely");
    // In any case: `due` added beside `Due` would make the note's properties unreadable. Its spelling stays.
    const p = propNamed(fm?.props, key);
    if (same(p, type, value)) return;
    const now = JSON.stringify(p ? [p.type, p.value] : null);
    if (first === undefined) first = now;
    else if (now !== first) throw Error(`“${key}” in ${fileName(path)} was changed elsewhere meanwhile: yours wasn't saved over it`);
    const changes = p ? setValue(fm!, p, value, type) : addProperty(fm, key, type, value);
    // Tracked work (cellEditor): a closing window's shut gate lets the edit through, and one refused anyway
    // is reported, not dropped (S1208 RY review r23).
    if (editing) {
      if (!ws.editors.change(path, { changes, userEvent: `${TRACKED_EDIT}.property`, scrollIntoView: false })) throw Error(`Could not change ${fileName(path)}`);
      return;
    }
    const done = await writeNoteFrom(path, doc.replace(changes.from, changes.to, Text.of(changes.insert.split("\n"))).toString(), start!, (text, at) => landed(ws, target, text, at), target.vault);
    if (done === "sent") await reconciling.get(turnKey(target.vault, target.path));
    if (done !== "stale") return;
    if (tries >= 4) throw Error(`${fileName(path)} kept changing: “${key}” wasn't saved`);
  }
}

/**
 * One accepted cell value, written after `before`, then `after`. Until then it is tracked work: a close
 * waits for it and counts it as unsaved, and a switch refuses. A date is committed when its field is
 * left, which a close's own blur can be (S1208 RY review r23).
 */
export function commitCell(ws: Workspace, path: string, key: string, type: PropertyType, value: Property["value"], before: Promise<void>, after: (target: CellTarget) => Promise<void> | void): Promise<void> {
  const untrack = trackWork(`“${key}” in ${fileName(path)}`, "save");
  const target = cellTarget(path);
  return before.then(() => writeCell(ws, target, key, type, value)).then(() => after(target)).finally(untrack);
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
  // The column's ID gives the property's name once, here: what is written is that name as it is.
  key = noteKey(key);
  const p: Property = prop ?? { key, type: kind, value: ["tags", "list", "aliases"].includes(kind) ? [] : kind === "checkbox" ? false : "", line: 0, count: 0 };
  const type = fits(p, kind) ? kind : p.type;
  let value = fits(p, kind) ? asType(p, kind) : p.value;
  // Serialize rapid checkbox/list edits, reading the latest text for each write.
  let writing = Promise.resolve();
  const view = ws.editors.viewOf(group);
  const commit = (next: Property["value"], part: string) => {
    writing = commitCell(ws, path, key, type, next, writing, async (target) => {
      if (part === "add" && el.isConnected) {
        const doc = ws.editors.doc(target.path) ?? Text.of((await noteStart(target)).text.split("\n"));
        const latest = propNamed(readFrontmatter(doc)?.props, key);
        if (latest) {
          const focused = el.contains(document.activeElement); value = latest.value;
          el.replaceChildren(...propertyValue(view, { ...latest, type }, commit).childNodes);
          if (focused) el.querySelector<HTMLElement>('[data-part="add"]')?.focus();
        }
      }
      changed();
    }).catch(error);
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
