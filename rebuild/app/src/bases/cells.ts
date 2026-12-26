import { Text } from "@codemirror/state";
import { api } from "../api";
import { noteReplaying, onHandoffDiscard, onHandoffRetarget, pendingNote, writeNoteFrom, type PendingNote } from "../vaultWrite";
import { onBackendRootChange, sourceVault } from "../vaultRoot";
import { keepFailedSave, TRACKED_EDIT, trackWork } from "../editGate";
import { fileName } from "../paths";
import { addProperty, asType, fits, readFrontmatter, sameName, setValue, type Property, type PropertyType } from "../editor/frontmatter";
import { cancelDate, propertyValue } from "../editor/properties";
import { h } from "../shell/dom";
import { notice } from "../shell/notice";
import { countLanding, landingCount } from "../shell/propertyIndex";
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

/**
 * An accepted cell edit (commitCell). `first`: the property the edit was made over, as setCell compares
 * it: as the cell showed it (`shown`, asked once the writes before it have ended), or without that, from
 * its first read. So a change made elsewhere before that read isn't written over (S1208 RY int5). `left`:
 * the property as the edit left it, or found it when it already had the value.
 */
interface CellEdit { ws: Workspace; target: CellTarget; key: string; type: PropertyType; value: Property["value"]; first?: Shown; shown?: () => Shown; left?: string }
/** A property as a cell shows it (stateOf), and the landing count it was read at (propertyIndex's readAt). */
export interface Shown { state: string; at: number }
const stateOf = (p: Property | undefined) => JSON.stringify(p ? [p.type, p.value] : null);

/**
 * Each property as this window's cells last left it (`state`), by vault, path and name, and the states their
 * writes went over in a row, each with the landing count of the last write over it (`over`; QUEUED until it
 * lands). A cell can still show one of those: its row was read before the write landed. An edit made there is
 * over this window's own change, not another's. A row read since the write landed and showing the older value
 * shows a change made after it, so the write says nothing about that row (S1208 RY int6).
 */
const own = new Map<string, { vault: string; path: string; key: string; state: string; over: Map<string, number> }>();
const QUEUED = Infinity;
const ownKey = (vault: string, path: string, key: string) => `${turnKey(vault, path)}\0${key.toLowerCase()}`;
/** A write of this window took the property from `over` to `state`, landing at count `at`. */
function leftAt({ vault, path }: CellTarget, key: string, over: string, state: string, at: number): void {
  const id = ownKey(vault, path, key), mine = own.get(id);
  own.set(id, { vault, path, key, state, over: new Map([...(mine?.state === over ? mine.over : []), [over, at]]) });
}
/** Whether the property, now `now`, was changed elsewhere since a cell showed it as `shown`. */
function changedElsewhere({ vault, path }: CellTarget, key: string, shown: Shown, now: string): boolean {
  if (now === shown.state) return false;
  const mine = own.get(ownKey(vault, path, key)), at = mine?.state === now ? mine.over.get(shown.state) : undefined;
  return at === undefined || (at === QUEUED ? !pendingNote(vault, path) : at <= shown.at);
}
/** A failure that trying again can't mend: the note says otherwise now, or can't be edited. */
class NotSaved extends Error {}

/**
 * Edits whose write failed, each with the function that ends its keeping (editGate's keepFailedSave). The
 * note has no editor here and nothing is queued, so this is the only copy: a close tries each again and
 * asks before dropping it (S1208 RY integration review int3). One goes once it is written, a newer edit of
 * the same cell takes its place, or its note is deleted.
 */
const failed = new Map<CellEdit, () => void>();
function forgetCell({ target, key }: CellEdit): void {
  for (const [edit, end] of [...failed]) {
    if (edit.target.vault !== target.vault || edit.target.path !== target.path || !sameName(edit.key, key)) continue;
    end();
    failed.delete(edit);
  }
}

/** One edit's write, in its turn. `again`: a failed one tried again, unless it ended meanwhile. */
async function writeEdit(edit: CellEdit, again: boolean): Promise<void> {
  if (again && !failed.has(edit)) return;
  try {
    await setCell(edit.ws, edit.target, edit.key, edit.type, edit.value, edit);
  } catch (err) {
    // Tried again only over the property it was made over: never over a change made since.
    edit.first ??= edit.shown?.();
    forgetCell(edit);
    if (!edit.target.deleted) {
      // The note isn't as the cell shows it: a table reads it again, so the value can be set over what is there.
      if (err instanceof NotSaved) edit.ws.vault.written(edit.target.path);
      failed.set(edit, keepFailedSave({
        label: () => cellLabel(edit.key, edit.target.path),
        ...(err instanceof NotSaved ? { reason: err.message } : { retry: () => inTurn(edit.target, () => writeEdit(edit, true)) }),
      }));
    }
    throw err;
  }
  forgetCell(edit);
}
const cellLabel = (key: string, path: string) => `“${key}” in ${fileName(path)}`;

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
  for (const target of new Set([...waiting, ...[...failed.keys()].map((edit) => edit.target)])) if (target.vault === vault && under(target.path)) target.path = swap(target.path);
  for (const [key, turn] of [...turns]) {
    const path = key.slice(key.indexOf("\0") + 1);
    if (!key.startsWith(`${vault}\0`) || !under(path)) continue;
    turns.delete(key);
    const to = turnKey(vault, swap(path)), there = turns.get(to);
    turns.set(to, there ? Promise.all([there, turn]).then(() => {}) : turn);
  }
  for (const [at, mine] of [...own]) {
    if (mine.vault !== vault || !under(mine.path)) continue;
    own.delete(at);
    mine.path = swap(mine.path);
    own.set(ownKey(vault, mine.path, mine.key), mine);
  }
});

onHandoffDiscard((vault, under) => {
  for (const target of waiting) if (target.vault === vault && under(target.path)) target.deleted = true;
  for (const edit of [...failed.keys()]) {
    if (edit.target.vault !== vault || !under(edit.target.path)) continue;
    // One being tried again isn't in `waiting`: its write must not make the note again (S1208 RY int8).
    edit.target.deleted = true;
    forgetCell(edit);
  }
  for (const [at, mine] of [...own]) if (mine.vault === vault && under(mine.path)) own.delete(at);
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
 * review r28, r29). Returns the landing's count.
 */
function landed(ws: Workspace, target: CellTarget, text: string, path: string): number {
  const at = turnKey(target.vault, path), count = countLanding();
  // The cell writes queued before it are in its text.
  for (const mine of own.values()) {
    if (mine.vault === target.vault && mine.path === path) for (const [over, was] of mine.over) if (was === QUEUED) mine.over.set(over, count);
  }
  ws.vault.written(path);
  const done = ws.editors.wrote(path, text).catch((err) => console.error(`Could not show the change to ${path}`, err));
  reconciling.set(at, done);
  void done.finally(() => { if (reconciling.get(at) === done) reconciling.delete(at); });
  return count;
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
  return inTurn(target, () => setCell(ws, target, key, type, value));
}

/** Run `write` once every write to the target's note before it has ended. */
function inTurn(target: CellTarget, write: () => Promise<void>): Promise<void> {
  const at = turnKey(target.vault, target.path);
  const run = (turns.get(at) ?? Promise.resolve()).then(write);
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
 * The property itself is compared with the one the edit was made over (CellEdit's `first`): changed since
 * to another value by someone else (another window, the same property), the cell's value isn't written
 * over it, and the conflict is reported (S1208 RY review r29, int5). Once written, the note's editor in this window
 * takes it as written (landed); the next cell's write waits for that.
 */
async function setCell(ws: Workspace, target: CellTarget, key: string, type: PropertyType, value: Property["value"], edit: Pick<CellEdit, "first" | "shown" | "left"> = {}) {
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
    if (fm && !fm.props) throw new NotSaved("This note's frontmatter cannot be edited safely");
    // In any case: `due` added beside `Due` would make the note's properties unreadable. Its spelling stays.
    const p = propNamed(fm?.props, key);
    const now = stateOf(p);
    edit.first ??= edit.shown?.() ?? { state: now, at: landingCount() };
    if (same(p, type, value)) { edit.left = now; return; }
    if (changedElsewhere(target, key, edit.first, now)) throw new NotSaved(`“${key}” in ${fileName(path)} was changed elsewhere meanwhile: yours wasn't saved over it`);
    const changes = p ? setValue(fm!, p, value, type) : addProperty(fm, key, type, value);
    const next = doc.replace(changes.from, changes.to, Text.of(changes.insert.split("\n")));
    const left = stateOf(propNamed(readFrontmatter(next)?.props, key));
    // Tracked work (cellEditor): a closing window's shut gate lets the edit through, and one refused anyway
    // is reported, not dropped (S1208 RY review r23).
    if (editing) {
      if (!ws.editors.change(path, { changes, userEvent: `${TRACKED_EDIT}.property`, scrollIntoView: false })) throw Error(`Could not change ${fileName(path)}`);
      edit.left = left;
      return leftAt(target, key, now, left, countLanding());
    }
    let count = QUEUED;
    const done = await writeNoteFrom(path, next.toString(), start!, (text, at) => { count = landed(ws, target, text, at); }, target.vault);
    if (done === "sent") await reconciling.get(turnKey(target.vault, target.path));
    if (done !== "stale") {
      edit.left = left;
      return leftAt(target, key, now, left, count);
    }
    if (tries >= 4) throw Error(`${fileName(path)} kept changing: “${key}” wasn't saved`);
  }
}

/**
 * One accepted cell value, written after `before`, then `after`. Until then it is tracked work: a close
 * waits for it and counts it as unsaved, and a switch refuses. A date is committed when its field is
 * left, which a close's own blur can be (S1208 RY review r23). One that fails is kept (writeEdit) before
 * the tracking ends, so a close never sees neither. `shown`: the property it is made over, as the cell
 * shows it. `after` is given the property as the write left it.
 */
export function commitCell(ws: Workspace, path: string, key: string, type: PropertyType, value: Property["value"], before: Promise<void>, after: (target: CellTarget, left: string) => Promise<void> | void, shown?: () => Shown): Promise<void> {
  const untrack = trackWork(cellLabel(key, path), "save");
  const target = cellTarget(path);
  const edit: CellEdit = { ws, target, key, type, value, shown };
  return before.then(() => inTurn(target, () => writeEdit(edit, false))).then(() => after(target, edit.left!)).finally(untrack);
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

export function cellEditor(ws: Workspace, group: Group, path: string, key: string, kind: PropertyType, prop: Property | undefined, readAt: number, changed: () => void, error: (e: unknown) => void) {
  // The column's ID gives the property's name once, here: what is written is that name as it is.
  key = noteKey(key);
  const p: Property = prop ?? { key, type: kind, value: ["tags", "list", "aliases"].includes(kind) ? [] : kind === "checkbox" ? false : "", line: 0, count: 0 };
  const type = fits(p, kind) ? kind : p.type;
  let value = fits(p, kind) ? asType(p, kind) : p.value;
  // The value last entered in the field, which can take another edit before the table is drawn again (S1208 RY int7).
  let entered = value;
  // Serialize rapid checkbox/list edits, reading the latest text for each write.
  let writing = Promise.resolve();
  // The note's property as this cell last knew it: as drawn, then as each write left it.
  let known: Shown = { state: stateOf(prop), at: readAt };
  const view = ws.editors.viewOf(group);
  const commit = (next: Property["value"], part: string) => {
    entered = next;
    writing = commitCell(ws, path, key, type, next, writing, async (target, left) => {
      known = { state: left, at: landingCount() };
      if (part === "add" && el.isConnected) {
        const at = landingCount();
        const doc = ws.editors.doc(target.path) ?? Text.of((await noteStart(target)).text.split("\n"));
        const latest = propNamed(readFrontmatter(doc)?.props, key);
        if (latest) {
          const focused = el.contains(document.activeElement); value = latest.value;
          known = { state: stateOf(latest), at };
          el.replaceChildren(...propertyValue(view, { ...latest, type }, commit).childNodes);
          if (focused) el.querySelector<HTMLElement>('[data-part="add"]')?.focus();
        }
      }
      changed();
    }, () => known).catch((err) => {
      // Not in the table's own line, which reading the note again clears.
      if (err instanceof NotSaved) notice([`${err.message}.`]);
      else error(err);
    });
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
      // A date is written on leaving its field, which the focus below does: its edit is ended first.
      if (input instanceof HTMLInputElement) { if (!cancelDate(input)) input.value = String(entered); } else if (input.isContentEditable) input.textContent = input.dataset.part === "add" ? "" : String(value);
      (el.closest("td") as HTMLElement)?.focus();
    }
  }, true);
  return el;
}
