// The open vault's settings, read from its .grove folder once the vault is
// open and written back a moment after they change. Reads go through get();
// changes go through set(), which tells the listeners at once (so a setting
// applies on the same frame) and schedules a debounced write of that one
// file. Nothing here runs while typing: only the settings UI and a few
// commands change settings.
//
// In a vault with an .obsidian folder, the settings Obsidian has too are
// read from .obsidian and a change to one is merged into Obsidian's file
// (settings/obsidian.ts); .grove keeps only Grove's own.

import { api } from "../api";
import { notice } from "../shell/notice";
import { retryDelay } from "../fileSave";
import { listeners } from "../listeners";
import { writesSealed } from "../saveSeal";
import { backendRoot, pageVault } from "../vaultRoot";
import { authoritativeConfig, writeVaultConfig } from "../vaultWrite";
import {
  defaults,
  FILES,
  type FileName,
  sanitize,
  sanitizeHotkeys,
  sanitizeTypes,
  serialize,
  serializeHotkeys,
  serializeTypes,
  type SettingsOf,
  type StoredHotkey,
} from "./schema";
import { applyBookmarkOps, type BookmarkOp, type Changes, groveOnly, isSharedFile, isSharedKey, mergeObsidian, NO_OBSIDIAN, OBSIDIAN_FILES, readObsidian, type SharedFile } from "./obsidian";

export type SettingsFile = FileName | "hotkeys.json" | "types.json" | "bookmarks.json";
/** Where a file's text goes: .grove/<file>, or obsidian/<file> for .obsidian/<file>. */
type Target = SettingsFile | `obsidian/${SharedFile}`;

const OBSIDIAN = "obsidian/";
const sharedOf = (target: Target): SharedFile | null => (target.startsWith(OBSIDIAN) ? (target.slice(OBSIDIAN.length) as SharedFile) : null);

const WRITE_DELAY = 500;

class SettingsStore {
  private values = new Map<FileName, Record<string, unknown>>();
  private extras = new Map<FileName, Record<string, unknown>>();
  private hotkeyMap: Record<string, StoredHotkey[]> = {};
  private typeMap: Record<string, string> = {};
  /** Bookmarks as Obsidian's bookmarks.json lists them: files, folders, groups, searches, … */
  private bookmarkList: unknown[] = [];
  private timers = new Map<Target, number>();
  private retryTimers = new Map<Target, number>();
  private retryAttempt = new Map<Target, number>();
  /** Bumped on every real change. An older write must not clear a newer one. */
  private generation = new Map<Target, number>();
  /** Files whose latest text is not on disk. flush() tries them again. */
  private failed = new Set<Target>();
  /** Writes for one file run one after another, so a newer snapshot waits its turn. */
  private chains = new Map<Target, Promise<void>>();
  /** Each .obsidian file's text as last read or written (null: missing), the base a merge starts from. */
  private obsidianText = new Map<SharedFile, string | null>();
  /** What Grove changed in each .obsidian file and hasn't written yet. */
  private obsidianChanges = new Map<SharedFile, Changes>();
  /** True when the open vault has an .obsidian folder: Obsidian's settings are read from it and written to it. */
  obsidian = false;
  private changes = listeners<[file: SettingsFile | null, key: string | null]>();
  /** Called with the file and key that changed (both null after a load). */
  readonly on = this.changes.on;

  constructor() {
    for (const [file, spec] of Object.entries(FILES) as [FileName, (typeof FILES)[FileName]][]) {
      this.values.set(file, defaults(spec) as Record<string, unknown>);
      this.extras.set(file, {});
    }
  }

  get<F extends FileName>(file: F): Readonly<SettingsOf<F>> {
    return this.values.get(file) as SettingsOf<F>;
  }

  /** Custom hotkeys by command id (commands not listed keep their defaults). */
  get hotkeys(): Readonly<Record<string, StoredHotkey[]>> {
    return this.hotkeyMap;
  }

  /** Property types chosen per name (types.json, in Obsidian's names: "multitext" for lists). */
  get propertyTypes(): Readonly<Record<string, string>> {
    return this.typeMap;
  }

  /** The bookmarks list, in Obsidian's bookmarks.json form. */
  get bookmarks(): readonly unknown[] {
    return this.bookmarkList;
  }

  /**
   * True after load() when the vault's .grove folder held none of Grove's
   * settings files (a vault Grove hasn't changed a setting in), so its first
   * settings may come from Cinder's or Obsidian's. A file that exists but
   * doesn't read counts as there.
   */
  fresh = false;

  /**
   * Read every settings file of the open vault. A missing file means
   * defaults; an unreadable one, or one that isn't JSON, too (with a
   * warning), and it is left alone on disk until a setting in it changes.
   */
  async load() {
    let found = false;
    let obsidian = true;
    const vault = pageVault() || backendRoot();
    // Disk first, then text still being handed off for this vault (it is newer than what was read).
    const text = async (name: Target): Promise<string | null> => {
      const disk = await api.readConfig(name);
      return authoritativeConfig(vault, name) ?? disk;
    };
    const read = async (name: SettingsFile) => {
      try {
        const disk = await text(name);
        if (disk !== null) found = true;
        return disk === null ? null : (JSON.parse(disk) as unknown);
      } catch (err) {
        found = true;
        console.warn(`Settings: could not read .grove/${name}, using defaults`, err);
        return null;
      }
    };
    // Obsidian's files: kept as text (the base of a later merge) and parsed. A file that
    // can't be read or parsed means Obsidian's defaults here, and it is never written.
    const readObs = async (name: SharedFile): Promise<unknown> => {
      try {
        const disk = await text(`${OBSIDIAN}${name}`);
        this.obsidianText.set(name, disk);
        return disk === null ? null : (JSON.parse(disk) as unknown);
      } catch (err) {
        if (String(err instanceof Error ? err.message : err).includes(NO_OBSIDIAN)) obsidian = false;
        else console.warn(`Settings: could not read .obsidian/${name}, using defaults`, err);
        return undefined;
      }
    };
    this.obsidianText.clear();
    this.obsidianChanges.clear();
    const files = Object.keys(FILES) as FileName[];
    const [grove, obs] = await Promise.all([
      Promise.all([read("hotkeys.json"), read("types.json"), read("bookmarks.json"), ...files.map(read)]),
      Promise.all(OBSIDIAN_FILES.map(readObs)),
    ]);
    const [hotkeys, types, bookmarks, ...raws] = grove;
    this.obsidian = obsidian;
    const fromObsidian = new Map(OBSIDIAN_FILES.map((name, i) => [name, obs[i]] as const));
    files.forEach((file, i) => {
      let raw = raws[i];
      if (obsidian && isSharedFile(file)) {
        // .grove keeps Grove's own keys (and keys Grove doesn't know); Obsidian's come from .obsidian.
        const own = raw && typeof raw === "object" && !Array.isArray(raw) ? Object.entries(raw).filter(([key]) => !isSharedKey(file, key) || !(key in FILES[file])) : [];
        raw = { ...Object.fromEntries(own), ...readObsidian(file, fromObsidian.get(file), Object.keys(FILES[file])) };
      }
      const { values, extra } = sanitize(FILES[file], raw);
      this.values.set(file, values as Record<string, unknown>);
      this.extras.set(file, extra);
    });
    const shared = (name: SharedFile, own: unknown) => (obsidian ? readObsidian(name, fromObsidian.get(name), []) : own);
    this.hotkeyMap = sanitizeHotkeys(shared("hotkeys.json", hotkeys));
    this.typeMap = sanitizeTypes(shared("types.json", types));
    const marks = shared("bookmarks.json", bookmarks) as { items?: unknown } | null;
    this.bookmarkList = Array.isArray(marks?.items) ? marks.items : [];
    // An Obsidian vault is set up already: nothing is imported into it.
    this.fresh = !found && !obsidian;
    this.changes.emit(null, null);
  }

  /**
   * Take a vault's first settings (imported from Cinder or Obsidian) and
   * write each of `files` now, so the import isn't offered again. Values
   * Grove would refuse are skipped. Resolves to the files that couldn't be
   * saved (the values still apply until the window closes).
   */
  async adopt(values: Partial<Record<FileName, Record<string, unknown>>>, files: readonly FileName[]): Promise<string[]> {
    for (const [file, changes] of Object.entries(values) as [FileName, Record<string, unknown>][]) {
      const spec = FILES[file] as Record<string, { valid(v: unknown): boolean }>;
      const current = this.values.get(file)!;
      for (const [key, value] of Object.entries(changes)) if (spec[key]?.valid(value)) current[key] = structuredClone(value);
    }
    this.fresh = false;
    this.changes.emit(null, null);
    const failed: string[] = [];
    await Promise.all(
      files.map(async (file) => {
        clearTimeout(this.timers.get(file));
        this.timers.delete(file);
        try {
          const status = await writeVaultConfig(file, serialize(FILES[file], this.values.get(file) as never, this.extras.get(file)));
          if (status === "queued") return;
        } catch (err) {
          console.warn(`Settings: could not save .grove/${file}`, err);
          failed.push(file);
        }
      }),
    );
    return failed;
  }

  /** Change one setting. Invalid values are refused (returns false). */
  set<F extends FileName, K extends keyof SettingsOf<F> & string>(file: F, key: K, value: SettingsOf<F>[K]): boolean {
    const spec = FILES[file] as Record<string, { valid(v: unknown): boolean }>;
    if (!spec[key]?.valid(value)) return false;
    const values = this.values.get(file)!;
    if (JSON.stringify(values[key]) === JSON.stringify(value)) return true;
    values[key] = value;
    this.changed(file, key);
    return true;
  }

  /** Set a command's hotkeys; null puts back its defaults. */
  setHotkeys(id: string, hotkeys: StoredHotkey[] | null) {
    this.hotkeyMap = withEntry(this.hotkeyMap, id, hotkeys);
    this.changed("hotkeys.json", id, hotkeys ?? undefined);
  }

  /** Choose a property name's type for the vault; null makes it automatic again. */
  setPropertyType(key: string, type: string | null) {
    if ((this.typeMap[key] ?? null) === type) return;
    this.typeMap = withEntry(this.typeMap, key, type);
    this.changed("types.json", key, type ?? undefined);
  }

  /** Add, remove or move bookmarks. The change is replayed onto the file as it is when written. */
  editBookmarks(ops: BookmarkOp[]) {
    if (!ops.length) return;
    this.bookmarkList = applyBookmarkOps(this.bookmarkList, ops);
    if (this.obsidian) {
      const changes = this.pending("bookmarks.json");
      changes.bookmarks.push(...ops);
    }
    this.changed("bookmarks.json", "items");
  }

  /** Files whose latest text has not reached disk, for the vault handoff. */
  pendingText(): { name: Target; text: string }[] {
    const files = new Set<Target>([...this.timers.keys(), ...this.retryTimers.keys(), ...this.failed]);
    const out: { name: Target; text: string }[] = [];
    for (const name of files) {
      const text = this.snapshot(name);
      if (text !== null) out.push({ name, text });
    }
    return out;
  }

  /** True when a settings file still has text that has not reached disk. */
  hasUnsaved(): boolean {
    return this.timers.size > 0 || this.retryTimers.size > 0 || this.failed.size > 0;
  }

  /**
   * Write everything still waiting, including a change that landed while an
   * older snapshot was in flight. False when the newest text is still dirty.
   */
  async flush(): Promise<boolean> {
    for (let pass = 0; pass < 8; pass++) {
      const files = new Set<Target>([...this.timers.keys(), ...this.retryTimers.keys(), ...this.failed]);
      if (!files.size) return true;
      await Promise.all([...files].map((file) => this.write(file)));
    }
    return !this.hasUnsaved();
  }

  /** What is waiting to be merged into one .obsidian file. */
  private pending(file: SharedFile): Changes {
    let changes = this.obsidianChanges.get(file);
    if (!changes) this.obsidianChanges.set(file, (changes = { values: new Map(), bookmarks: [] }));
    return changes;
  }

  /**
   * Tell the listeners at once, and write the file a moment later: Obsidian's
   * file for one of Obsidian's settings in an Obsidian vault, .grove's otherwise.
   * `value` is what an Obsidian merge writes for the key (undefined removes it).
   */
  private changed(settingsFile: SettingsFile, key: string, value: unknown = (this.values.get(settingsFile as FileName) ?? {})[key]) {
    this.changes.emit(settingsFile, key);
    let file: Target = settingsFile;
    if (this.obsidian && isSharedKey(settingsFile, key)) {
      file = `${OBSIDIAN}${settingsFile as SharedFile}`;
      if (settingsFile !== "bookmarks.json") this.pending(settingsFile as SharedFile).values.set(key, value);
    }
    this.generation.set(file, (this.generation.get(file) ?? 0) + 1);
    this.failed.add(file);
    this.retryAttempt.delete(file);
    const retry = this.retryTimers.get(file);
    if (retry) clearTimeout(retry);
    this.retryTimers.delete(file);
    clearTimeout(this.timers.get(file));
    this.timers.set(file, window.setTimeout(() => { void this.write(file); }, WRITE_DELAY));
  }

  /** Queue one attempt behind whatever write of this file is already running. */
  private write(file: Target): Promise<void> {
    const prev = this.chains.get(file) ?? Promise.resolve();
    const job = prev.then(() => this.writeOnce(file));
    this.chains.set(file, job.then(() => {}, () => {}));
    return job;
  }

  private async writeOnce(file: Target): Promise<void> {
    // Clear the timer only as this attempt takes its snapshot, so a change
    // that arrives while the write is in flight keeps the timer it just armed.
    const timer = this.timers.get(file);
    if (timer) clearTimeout(timer);
    this.timers.delete(file);
    const retry = this.retryTimers.get(file);
    if (retry) clearTimeout(retry);
    this.retryTimers.delete(file);
    const source = pageVault() || backendRoot();
    if (writesSealed() || (pageVault() && backendRoot() !== pageVault())) {
      this.failed.add(file);
      const text = this.snapshot(file);
      if (text !== null) void writeVaultConfig(file, text, source);
      return;
    }
    const gen = this.generation.get(file) ?? 0;
    const shared = sharedOf(file);
    if (shared) {
      // Merge into the file as it is now: Obsidian (or Obsidian Sync) may have changed it since.
      try {
        this.obsidianText.set(shared, await api.readConfig(file));
      } catch (err) {
        console.warn(`Settings: could not read .obsidian/${shared} before saving`, err);
      }
    }
    const text = this.snapshot(file);
    if (text === null) {
      // Nothing to write: the change is already on disk, or the file can't be merged safely.
      this.settled(file, gen);
      return;
    }
    try {
      const status = await writeVaultConfig(file, text, source);
      if (status === "queued") {
        this.failed.add(file);
        this.timers.set(file, window.setTimeout(() => { void this.write(file); }, WRITE_DELAY));
        return;
      }
    } catch (err) {
      console.warn(`Settings: could not save .grove/${file}`, err);
      this.failed.add(file);
      if ((this.generation.get(file) ?? 0) !== gen || this.timers.has(file)) return;
      const n = this.retryAttempt.get(file) ?? 0;
      this.retryAttempt.set(file, n + 1);
      this.retryTimers.set(file, window.setTimeout(() => { void this.write(file); }, retryDelay(n)));
      return;
    }
    if (shared) this.obsidianText.set(shared, text);
    this.settled(file, gen);
  }

  /** The newest text is on disk (unless a newer change came in meanwhile). */
  private settled(file: Target, gen: number) {
    if ((this.generation.get(file) ?? 0) !== gen || this.timers.has(file)) return;
    this.failed.delete(file);
    this.retryAttempt.delete(file);
    const shared = sharedOf(file);
    if (shared) this.obsidianChanges.delete(shared);
  }

  /** The text to write, or null when there is nothing to write. */
  private snapshot(file: Target): string | null {
    const shared = sharedOf(file);
    if (shared) {
      const merged = mergeObsidian(shared, this.obsidianText.get(shared) ?? null, this.obsidianChanges.get(shared) ?? { values: new Map(), bookmarks: [] });
      if ("error" in merged) {
        // Never overwrite a file Grove can't read: Obsidian would lose whatever it holds.
        console.warn(`Settings: not saved, ${merged.error}`);
        notice([`Grove didn't save this setting to Obsidian: ${merged.error}.`, "It applies until Grove closes."]);
        return null;
      }
      return merged.changed ? merged.text : null;
    }
    if (file === "hotkeys.json") return serializeHotkeys(this.hotkeyMap);
    if (file === "types.json") return serializeTypes(this.typeMap);
    if (file === "bookmarks.json") return JSON.stringify({ items: this.bookmarkList }, null, 2) + "\n";
    const name = file as FileName;
    const spec = this.obsidian ? groveOnly(name, FILES[name]) : FILES[name];
    return serialize(spec, this.values.get(name) as never, this.extras.get(name));
  }
}

/** A copy of a map with one entry set, or removed (null). */
function withEntry<T>(map: Record<string, T>, key: string, value: T | null): Record<string, T> {
  const next = { ...map };
  if (value) next[key] = value;
  else delete next[key];
  return next;
}

export const settings = new SettingsStore();
