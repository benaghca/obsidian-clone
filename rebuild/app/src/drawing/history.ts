// Undo and redo for a drawing. A step keeps copies of the raw records it
// changed, before and after, plus the length of `elements` either side, so
// undo puts the file's own records back rather than inverting an edit. Undoing
// every step returns the scene to what was read, and the scene is clean
// again: a save then writes the original bytes.
//
// A gesture runs as a transaction. `preview` changes an element without a new
// version while the pointer moves; `commit` makes one stamped change per
// element and records the step. `cancel` (Escape) puts everything back.

import {
  addElement, addFiles, cloneRecord, findElement, previewElement, putFiles, putRecord, recordAt, restoreRecords, rewriteStoredText, updateElement,
  type AddedFiles, type DrawingElement, type Json, type JsonObject, type Scene, type Stamp,
} from "./scene";

type Patch = Record<string, Json | undefined>;

export interface Step {
  before: Map<number, JsonObject>;
  after: Map<number, JsonObject>;
  lengthBefore: number;
  lengthAfter: number;
  selectionBefore: string[];
  selectionAfter: string[];
  /** Image files the step brought in (a pasted picture). */
  files?: AddedFiles;
  /** The step changed the stacking order. */
  order?: true;
}

const LIMIT = 200;
const lengthOf = (scene: Scene) => Array.isArray(scene.data.elements) ? scene.data.elements.length : 0;

export class Transaction {
  readonly lengthBefore: number;
  readonly selectionBefore: string[];
  private readonly before = new Map<number, JsonObject>();
  private readonly slots = new Map<string, number>();
  private readonly pending = new Map<string, Patch>();
  private readonly dirtyBefore: boolean;
  private done = false;
  private files: AddedFiles | null = null;
  private order = false;

  constructor(private readonly history: DrawingHistory, readonly scene: Scene, selection: readonly string[], private readonly stamp: Stamp) {
    this.lengthBefore = lengthOf(scene);
    this.selectionBefore = [...selection];
    this.dirtyBefore = scene.dirty;
    history.watch(this);
  }

  /** A rename's new link text, in the records this transaction would restore or is previewing. */
  rewriteText(apply: (text: string) => string): void {
    for (const raw of this.before.values()) rewriteStoredText(raw, apply);
    for (const [id, patch] of this.pending) {
      let next = patch, changed = false;
      for (const key of ["text", "originalText"] as const) {
        const value = patch[key];
        if (typeof value !== "string") continue;
        const rewritten = apply(value);
        if (rewritten === value) continue;
        next = { ...next, [key]: rewritten };
        changed = true;
      }
      if (changed) this.pending.set(id, next);
    }
  }

  /** Remember element `id` as it is now, before the first change to it. */
  touch(id: string): DrawingElement | undefined {
    const el = findElement(this.scene, id);
    if (!el) return undefined;
    if (!this.slots.has(id)) {
      this.slots.set(id, el.slot);
      const raw = recordAt(this.scene, el.slot);
      if (raw && el.slot < this.lengthBefore) this.before.set(el.slot, cloneRecord(raw));
    }
    return el;
  }

  /** A live change: drawn now, stamped once at `commit`. Each call replaces the last one for `id`. */
  preview(id: string, patch: Patch): DrawingElement | undefined {
    const el = this.touch(id);
    if (!el) return undefined;
    const slot = this.slots.get(id)!;
    const base = this.before.get(slot);
    // Start from the record as it was, so a field the last frame set and this one doesn't goes back.
    if (base) putRecord(this.scene, slot, base);
    this.pending.set(id, patch);
    return previewElement(this.scene, id, patch);
  }

  /** A stamped change, made now. */
  update(id: string, patch: Patch): DrawingElement | undefined {
    if (!this.touch(id)) return undefined;
    return updateElement(this.scene, id, patch, this.stamp);
  }

  /**
   * `patch` on top of what this transaction already holds for `id`: added to
   * its live change if it has one, made now if not. A gesture that gathers
   * every element's patch first and merges each once stamps it once.
   */
  merge(id: string, patch: Patch): DrawingElement | undefined {
    const live = this.pending.get(id);
    return live ? this.preview(id, { ...live, ...patch }) : this.update(id, patch);
  }

  /**
   * Fold `patch` into the live change for `id` and draw it now, without a new
   * version. `commit` stamps it once. Unlike `merge`, this never stamps on
   * the first call, so a gesture can add followers on every frame.
   */
  absorb(id: string, patch: Patch): DrawingElement | undefined {
    const live = this.pending.get(id);
    return this.preview(id, live ? { ...live, ...patch } : patch);
  }

  /** Whether `id` has a live change waiting for `commit`. */
  isLive(id: string): boolean { return this.pending.has(id); }

  add(type: string, props: Record<string, Json>): DrawingElement {
    const el = addElement(this.scene, type, props, this.stamp);
    this.slots.set(el.id, el.slot);
    return el;
  }

  /** Bring in the image files added elements use, those the drawing doesn't have yet. Once per transaction. */
  addFiles(files: Record<string, JsonObject>) { this.files ??= addFiles(this.scene, files); }

  /** Put the drawing's elements in another order: `next` is `scene.elements`, rearranged. */
  reorder(next: readonly DrawingElement[]) {
    const places = this.scene.elements.map((e) => e.slot);
    const records = next.map((e) => cloneRecord(recordAt(this.scene, e.slot)!));
    const moved = new Map<number, JsonObject>();
    next.forEach((e, i) => {
      const slot = places[i];
      if (e.slot === slot) return;
      if (!this.before.has(slot)) this.before.set(slot, cloneRecord(recordAt(this.scene, slot)!));
      moved.set(slot, records[i]);
      this.slots.set(e.id, slot);
    });
    restoreRecords(this.scene, moved, lengthOf(this.scene));
    this.scene.dirty = true;
    this.order = true;
  }

  /** Ids this transaction changed or added. */
  ids(): string[] { return [...this.slots.keys()]; }

  /** Finish: stamp the live changes and record the step. Returns false if nothing changed. */
  commit(selection: readonly string[]): boolean {
    if (this.done) return false;
    this.done = true;
    this.history.unwatch(this);
    for (const [id, patch] of this.pending) {
      const slot = this.slots.get(id)!;
      const base = this.before.get(slot);
      if (!base) continue;
      putRecord(this.scene, slot, base);
      updateElement(this.scene, id, patch, this.stamp);
    }
    const length = lengthOf(this.scene);
    const after = new Map<number, JsonObject>();
    for (const slot of [...this.slots.values(), ...this.before.keys()]) {
      const raw = recordAt(this.scene, slot);
      if (raw && !after.has(slot)) after.set(slot, cloneRecord(raw));
    }
    for (let slot = this.lengthBefore; slot < length; slot++) {
      const raw = recordAt(this.scene, slot);
      if (raw && !after.has(slot)) after.set(slot, cloneRecord(raw));
    }
    let changed = length !== this.lengthBefore;
    if (!changed) for (const [slot, raw] of this.before) if (JSON.stringify(raw) !== JSON.stringify(after.get(slot))) { changed = true; break; }
    if (!changed) {
      if (this.files) putFiles(this.scene, this.files, false);
      this.scene.dirty = this.dirtyBefore;
      return false;
    }
    this.history.push({ before: this.before, after, lengthBefore: this.lengthBefore, lengthAfter: length, selectionBefore: this.selectionBefore, selectionAfter: [...selection], ...(this.files && { files: this.files }), ...(this.order && { order: true as const }) });
    return true;
  }

  /** Put back everything this transaction changed and drop what it added. */
  cancel() {
    if (this.done) return;
    this.done = true;
    this.history.unwatch(this);
    restoreRecords(this.scene, this.before, this.lengthBefore);
    if (this.files) putFiles(this.scene, this.files, false);
    this.scene.dirty = this.dirtyBefore;
  }
}

export class DrawingHistory {
  private undoStack: Step[] = [];
  private redoStack: Step[] = [];
  /** Transactions begun and not yet committed or cancelled. */
  private live = new Set<Transaction>();
  /** Steps applied since the scene was read; at 0 the scene matches the file it came from. */
  private depth = 0;
  constructor(private readonly stamp: Stamp = {}) {}

  begin(scene: Scene, selection: readonly string[]): Transaction {
    return new Transaction(this, scene, selection, this.stamp);
  }

  /** Remember a transaction until it commits or cancels, so a link update can reach its records. */
  watch(tx: Transaction): void { this.live.add(tx); }
  unwatch(tx: Transaction): void { this.live.delete(tx); }

  /**
   * A rename's new link text in every undo and redo record, and in a gesture still under way.
   * Undo of a later edit then keeps the new link (S1208 TL).
   */
  rewriteText(apply: (text: string) => string): void {
    for (const step of [...this.undoStack, ...this.redoStack]) {
      for (const raw of step.before.values()) rewriteStoredText(raw, apply);
      for (const raw of step.after.values()) rewriteStoredText(raw, apply);
    }
    for (const tx of this.live) tx.rewriteText(apply);
  }

  push(step: Step) {
    this.undoStack.push(step);
    if (this.undoStack.length > LIMIT) {
      this.undoStack.shift();
      // The oldest step can't be undone now, so the read state can't come back.
      this.depth = Number.NaN;
    }
    this.redoStack = [];
    this.depth++;
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }

  /** Undo one step. Returns the selection to show, or null if there was nothing to undo. */
  undo(scene: Scene): string[] | null {
    const step = this.undoStack.pop();
    if (!step) return null;
    restoreRecords(scene, step.before, step.lengthBefore);
    if (step.files) putFiles(scene, step.files, false);
    this.redoStack.push(step);
    this.depth--;
    scene.dirty = this.depth !== 0;
    return step.selectionBefore;
  }

  redo(scene: Scene): string[] | null {
    const step = this.redoStack.pop();
    if (!step) return null;
    restoreRecords(scene, step.after, step.lengthAfter);
    if (step.files) putFiles(scene, step.files, true);
    this.undoStack.push(step);
    this.depth++;
    scene.dirty = true;
    return step.selectionAfter;
  }

  /** The step undo (or redo) would apply next, for redrawing what it touches. */
  peek(forward: boolean): Step | undefined {
    const stack = forward ? this.redoStack : this.undoStack;
    return stack[stack.length - 1];
  }

  clear() { this.undoStack = []; this.redoStack = []; this.depth = 0; }
}

/** Ids of the elements a step touches, to redraw after undo or redo. */
export function stepIds(step: Pick<Step, "before" | "after">): string[] {
  const ids = new Set<string>();
  for (const raw of [...step.before.values(), ...step.after.values()]) if (typeof raw.id === "string") ids.add(raw.id);
  return [...ids];
}
