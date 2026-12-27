// The open vault's settings, read from its .grove folder once the vault is
// open and written back a moment after they change. Reads go through get();
// changes go through set(), which tells the listeners at once (so a setting
// applies on the same frame) and schedules a debounced write of that one
// file. Nothing here runs while typing: only the settings UI and a few
// commands change settings.
//
// In a vault with an .obsidian folder, the settings Obsidian has too are
// read from .obsidian and a change to one is an edit (key and value, or a
// bookmark change), put at once in that file's lane in the durable handoff
// record (vaultWrite.ts), behind any older edit, and merged into Obsidian's
// file as it is on disk when written (settings/obsidianWrite.ts); .grove
// keeps only Grove's own. An edit that can't be written yet stays in the
// record, so a close or a vault switch keeps it for the next open.

import { api } from "../api";
import { notice } from "../shell/notice";
import { KEPT_COPY, NO_SAFE_REPLACE } from "./obsidianWrite";
import { retryDelay } from "../fileSave";
import { listeners } from "../listeners";
import { editsFrozen } from "../editGate";
import { writesSealed } from "../saveSeal";
import { backendRoot, pageVault } from "../vaultRoot";
import { authoritativeConfig, commitObsidianLane, obsidianDurable, obsidianPending, pendingObsidianEdits, setObsidianReport, stageObsidianEdits, writeVaultConfig } from "../vaultWrite";
import type { Committed } from "./obsidianWrite";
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
import { isTreeOp } from "./bookmarkTree";
import {
  applyBookmarkOps,
  type BookmarkOp,
  type Changes,
  groveOnly,
  isSharedFile,
  isSharedKey,
  mergeObsidian,
  NO_OBSIDIAN,
  OBSIDIAN_FILES,
  readObsidian,
  type SharedFile,
} from "./obsidian";

export type SettingsFile = FileName | "hotkeys.json" | "types.json" | "bookmarks.json";
/** Where a file's text goes: .grove/<file>, or obsidian/<file> for .obsidian/<file>. */
type Target = SettingsFile | `obsidian/${SharedFile}`;

const OBSIDIAN = "obsidian/";
const sharedOf = (target: Target): SharedFile | null => (target.startsWith(OBSIDIAN) ? (target.slice(OBSIDIAN.length) as SharedFile) : null);

const WRITE_DELAY = 500;

/** A change as one window tells the others: a key's new value (undefined removes a hotkey or a type), or bookmark edits. */
interface SharedChange {
  writer?: string;
  file: SettingsFile;
  key: string;
  value: unknown;
  /** When it was made: of two changes to one key the later counts, in every window. */
  at: number;
}
/** How long a change is told again to a window that starts: longer than reading the settings takes. */
const LATELY = 10_000;

/**
 * One rename that carried a covered bookmark. `op` is that move in the replay batch, so another
 * arrival on the same path is a different op and is not this chain. Steps are in chain order.
 */
type CoveredStep = { op: Extract<BookmarkOp, { op: "move" }>; from: string; to: string };

/**
 * A bookmark a covered drop took. `item` is what the originating rename recorded, path included.
 * `lineage` is the moves that carried it, fixed when the drop was covered.
 */
type CoveredIdentity = { item: Record<string, unknown>; lineage: readonly CoveredStep[] };

/**
 * A covered drop removed from the replay while a rename that remembers one of its bookmarks is
 * still open. `taken` ties each bookmark to the moves that carried it. The drop itself is not
 * replayed. A later snapshot accounts for a bookmark only through that recorded chain, not by
 * walking paths. Another arrival on one of those paths is not part of it. A file the drop took
 * at another path does not count, even when the creation time is the same or both are missing.
 * The evidence is forgotten once every such rename is retired, or once the dropped group or that
 * bookmark is back on a path its own chain recorded. An unrelated file with the same creation
 * time, or with none, does not count as that return.
 */
type CoveredRemoval = { op: Extract<BookmarkOp, { op: "drop" }>; taken: readonly CoveredIdentity[] };

export class SettingsStore {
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
  /** Failures already shown, per file, until it saves again. */
  private refused = new Map<SharedFile, Set<string>>();
  /** Kept copies already named in a notice, by this page. */
  private keptShown = new Set<string>();
  /** Waiting for a file's changes to reach disk (whenSaved). */
  private saveWaiters = new Map<Target, (() => void)[]>();
  /** The bookmarks list as read from disk, before edits still being handed off. */
  private diskBookmarks: unknown[] = [];
  /** True when the open vault has an .obsidian folder: Obsidian's settings are read from it and written to it. */
  obsidian = false;
  private changes = listeners<[file: SettingsFile | null, key: string | null]>();
  /** Called with the file and key that changed (both null after a load). */
  readonly on = this.changes.on;

  /** Grove's other windows on this machine; null until shareWithWindows. */
  private windows: BroadcastChannel | null = null;
  private bookmarkWriter?: string;
  /** Changes made here that lately() picks from. */
  private told: SharedChange[] = [];
  /** When each setting changed last, here or in another window, by file and key. */
  private newest = new Map<string, number>();
  /**
   * Highest `at` a committed snapshot is known to contain, per version key.
   * A live batch does not advance this, and a later save must not copy a live-only
   * `newest` in either: hearing Y does not prove X arrived.
   */
  private covered = new Map<string, number>();
  /** Bookmark list from the last load. Batches since then replay onto it in sender order. */
  private bookmarkBase: unknown[] = [];
  /** Bookmark batches ahead of that snapshot, including ones that arrived out of order. */
  private bookmarkBatches: SharedChange[] = [];
  /**
   * Files and folders each remembered move placed at its new path, creation time included.
   * Replaying that move renames those identities only. A different bookmark that reused the
   * path, including a path a chain passed through, stays where the snapshot put it.
   * A later adoption replays by this memory before refreshing it, and does not add a file
   * that memory does not already name. An identity the list no longer holds is kept, so the
   * next replay does not rename every file on the path. A bookmark whose own later step
   * has already landed is dropped from this memory even while another bookmark keeps the
   * rename, so the next replay does not move it. The rename is retired only when every
   * identity still kept here is accounted for: at the new path, followed through later
   * moves that carried that bookmark, or taken by a removal the snapshot contains. A later
   * move that carried a different bookmark does not aim this one. One that is back on the
   * old path keeps the rename. A removal that
   * left the replay while this rename is still open stays in `coveredRemovals`.
   */
  private movedAs = new Map<BookmarkOp, readonly Record<string, unknown>[]>();
  /**
   * Bookmarks a move already knew were not the ones it carried. A destination
   * resident is the reported case: that file was at the new path before the
   * rename. A file on any other path, with the same creation time or with
   * none, is the same evidence once a snapshot puts it where this chain is
   * judged. The title is what tells them apart. A snapshot that omits the
   * bookmark the move carried can leave one of these as the only file of
   * that creation time. That file is not the chain arriving, and it is not
   * the retitle of this chain. Kept the way `movedAs` is kept: a later
   * reconstruction that no longer shows the file does not forget it.
   */
  private knownStrangers = new Map<BookmarkOp, readonly Record<string, unknown>[]>();
  /**
   * Title edits a snapshot already showed, remembered on the move that carried
   * the bookmark. Replay accepts either name. The identity keeps the title the
   * move recorded, so a stale file that still has that name still matches, and
   * a file that has the landed name matches too. Each pair keeps the creation
   * time and the recorded title of the bookmark it was learned from. A different
   * bookmark does not take it, including one that shares the title, the creation
   * time, or having none.
   */
  private titleLinks = new Map<BookmarkOp, readonly TitleLink[]>();
  /**
   * Covered drops discarded while a rename in `movedAs` still remembers a bookmark they took.
   * Each kept bookmark is that rename identity, path included, so a different file the drop
   * took does not count. The next adoption can retire that rename when the other bookmarks
   * have arrived. The drop is not applied again. A group or bookmark that has come back is
   * not in here, including after an identical snapshot, so a later disappearance is not
   * blamed on the old drop, and a survivor still short of the rename keeps it.
   * A file counts as back only on a path its own recorded chain named. One on another path, with the
   * same creation time or with none, does not clear the evidence. A chain recorded for another
   * arrival at the same path does not either.
   */
  private coveredRemovals: CoveredRemoval[] = [];
  /**
   * `${version}@${at}` for every batch in `bookmarkBatches`, and for a live batch left out of that
   * list because a later covered op on the same bookmark is already in the snapshot. Forgetting the
   * id would let a redelivery replay the older op and undo the later one.
   */
  private seenBatch = new Set<string>();
  /**
   * Latest covered effect an adopted snapshot actually contains, per bookmark and effect.
   * A title does not supersede a placement. Presence and absence do supersede each other.
   * The order is the batch time, the writer, and the op's index in that batch, so a remove and
   * a re-add in one batch stay in that order after the batch itself is dropped. An unrelated
   * bookmark, or a newer re-add, is not rejected. Dropping a group also floors each group inside
   * it, under the same absence effect, so an older insert aimed there is not replayed at the root.
   * An insert does not floor the group it names: another insert into that group is not the same one.
   * A placement is floored by creation time and every field but the title, so two bookmarks that
   * share a path do not cancel each other. The path key still carries that placement, so an older
   * removal of the path loses to it. An identical snapshot records those floors too: the batches
   * stay, and without them an older removal replays first and the placement has nothing to move.
   * Any later op the snapshot contains is part of that check, a place, an insert, an add or a
   * title of what those added, so a sibling that landed after the place does not cost it the
   * floor. A placement into a removed group, including one nested inside the drop, is rejected
   * as an insert is. So is any older op that rewrites an entry the drop took, or the group's own
   * title: replayed first, it changes what the drop held, or the entry the drop names, and the
   * group comes back.
   * A rename is superseded by the chain that carried its bookmarks, not by a path it used.
   * A later rename that shares a path, one that ends there, or an add or removal of another
   * file on that path, does not retire an earlier chain that is still open. The path floor
   * that rejects an older removal of a rename stays on the path that rename landed on.
   * A drop's member-path floor is the same: a remembered move is rejected only on the chain
   * that carried the dropped bookmark. The path alone still rejects a move that has no chain,
   * because replaying that move renames every file there. An older edit of the bookmark the
   * drop took still loses.
   */
  private bookmarkFloor = new Map<string, Map<BookmarkEffect, BookmarkOrder>>();
  /**
   * Chain key for each bookmark a remembered move carried. The key is the earliest move of that
   * bookmark's chain and the bookmark itself. Two bookmarks one path-wide move carried do not
   * share a key, so a later step that carried only one of them does not retire the other.
   * That bookmark's key is removed while the op stays, so a member-path floor on it does
   * not reject the bookmarks still on the op. Two moves share a key only when they carried
   * that same bookmark. A later chain that reused a path does not. Rebuilt whenever covered
   * floors are recorded, then trimmed to the bookmarks the op still replays.
   */
  private moveIdentityKeys = new Map<BookmarkOp, readonly string[]>();
  /** Where each contained move's bookmarks ended, followed through later contained steps of that chain. */
  private moveLandedPaths = new Map<BookmarkOp, readonly string[]>();
  /** Changes heard before load() is done, to apply on top of what it reads. Null once it is. */
  private early: SharedChange[] | null = null;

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

  /** The bookmarks the vault's file held when it was read, without edits not yet written. */
  get bookmarksOnDisk(): readonly unknown[] {
    return this.diskBookmarks;
  }

  /**
   * Resolves once `file`'s changes are on disk: written, or already what the file says.
   * Never resolves while they are only queued, handed off or refused.
   */
  whenSaved(file: SettingsFile): Promise<void> {
    const target = this.targetOf(file);
    const shared = sharedOf(target);
    const waiting = shared && obsidianPending(pageVault() || backendRoot(), shared);
    if (!waiting && !this.failed.has(target) && !this.timers.has(target) && !this.retryTimers.has(target)) return Promise.resolve();
    return new Promise((resolve) => {
      const list = this.saveWaiters.get(target) ?? [];
      list.push(resolve);
      this.saveWaiters.set(target, list);
    });
  }

  /**
   * True after load() when the vault's .grove folder held none of Grove's
   * settings files (a vault Grove hasn't changed a setting in), so its first
   * settings may come from Cinder's. Never true in an Obsidian vault. A file that exists but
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
    // Snapshot committed versions BEFORE reads. A commit during a slow read still needs its broadcast.
    this.newest.clear();
    this.covered.clear();
    if (this.windows) {
      try {
        const versions = JSON.parse(localStorage.getItem(`grove-settings-versions:${vault}`) ?? "{}");
        for (const [key, at] of Object.entries(versions)) if (typeof at === "number") {
          this.newest.set(key, at);
          this.covered.set(key, at);
        }
      } catch { /* Storage unavailable: live messages still work. */ }
    }
    // Each file's own bookmarks as read from disk, kept apart: which one counts depends on
    // whether this is an Obsidian vault, known only once every read is back.
    let groveBookmarks: unknown = null;
    let obsidianBookmarks: unknown = null;
    // Disk first, then text still being handed off for this vault (it is newer than what was read).
    const read = async (name: SettingsFile) => {
      try {
        const onDisk = await api.readConfig(name);
        if (name === "bookmarks.json" && onDisk !== null) groveBookmarks = parseOr(onDisk);
        const disk = authoritativeConfig(vault, name) ?? onDisk;
        if (disk !== null) found = true;
        return disk === null ? null : (JSON.parse(disk) as unknown);
      } catch (err) {
        found = true;
        console.warn(`Settings: could not read .grove/${name}, using defaults`, err);
        return null;
      }
    };
    // Obsidian's files, with the edits still being handed off for this vault merged in (they are
    // newer than the file). A file that can't be read or parsed means Obsidian's defaults here;
    // it is written only once a later read succeeds (settings/obsidianWrite.ts).
    const readObs = async (name: SharedFile): Promise<unknown> => {
      try {
        const disk = await api.readConfig(`${OBSIDIAN}${name}`);
        if (name === "bookmarks.json" && disk !== null) obsidianBookmarks = parseOr(disk);
        const edits = pendingObsidianEdits(vault, name);
        const merged = edits ? mergeObsidian(name, disk, edits) : null;
        const text = merged && !("error" in merged) && merged.changed ? merged.text : disk;
        return text === null ? null : (JSON.parse(text) as unknown);
      } catch (err) {
        if (String(err instanceof Error ? err.message : err).includes(NO_OBSIDIAN)) obsidian = false;
        else console.warn(`Settings: could not read .obsidian/${name}, using defaults`, err);
        return undefined;
      }
    };
    this.refused.clear();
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
    if (obsidian) void this.showKeptCopies();
    const onDisk = (obsidian ? obsidianBookmarks : groveBookmarks) as { items?: unknown } | null;
    this.diskBookmarks = Array.isArray(onDisk?.items) ? onDisk.items : [];
    // Replay starts from this snapshot. Batches heard while the files were read are not part of it.
    this.bookmarkBase = structuredClone(this.bookmarkList) as unknown[];
    this.bookmarkBatches = [];
    this.movedAs.clear();
    this.knownStrangers.clear();
    this.titleLinks.clear();
    this.coveredRemovals = [];
    this.seenBatch.clear();
    this.bookmarkFloor.clear();
    this.moveIdentityKeys.clear();
    this.moveLandedPaths.clear();
    resetBookmarkOpEpoch();
    // An Obsidian vault is set up already: nothing is imported into it.
    this.fresh = !found && !obsidian;
    for (const change of this.early ?? []) this.hear(change);
    this.early = null;
    this.changes.emit(null, null);
  }

  /**
   * Take a vault's first settings (imported from Cinder; an Obsidian vault is read live, never imported) and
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

  /**
   * A change made in one of Grove's windows applies in the others too, at once (S1208 TJ: a note's own window
   * and the main one each kept their own until a restart, and the next change in either wrote its older values
   * of the rest over a .grove file). The window that made it writes it.
   *
   * Before load(), so that nothing falls between: a change told while the files are read is applied on top of them,
   * and the others are asked for what they changed lately, which the read may have come too early for.
   */
  shareWithWindows() {
    if (this.windows || typeof BroadcastChannel === "undefined") return;
    this.windows = new BroadcastChannel("grove-settings");
    this.windows.onmessage = ({ data }: MessageEvent<{ vault: string; changes: SharedChange[] | null }>) => {
      if (data.vault !== (pageVault() || backendRoot())) return;
      if (!data.changes) this.tellWindows(this.lately());
      else if (this.early) this.early.push(...data.changes);
      else for (const change of data.changes) if (this.hear(change)) this.changes.emit(change.file, change.key);
    };
    this.early = [];
    this.tellWindows(null);
  }

  /** Stop, for a test's window that goes. */
  leaveWindows() {
    this.windows?.close();
    this.windows = null;
  }

  private tellWindows(changes: SharedChange[] | null) {
    this.windows?.postMessage({ vault: pageVault() || backendRoot(), changes });
  }

  /** Note a change made here, and tell the others. */
  private share(file: SettingsFile, key: string, value: unknown) {
    // Bookmark batches are ordered within a sender only. A saved batch from
    // another window says nothing about this window's pending edits.
    const writer = this.windows && file === "bookmarks.json" ? (this.bookmarkWriter ??= crypto.randomUUID()) : undefined;
    const version = `${file}/${writer ?? key}`;
    const at = Math.max(Date.now(), (this.newest.get(version) ?? 0) + 1);
    const change: SharedChange = { file, key, value: structuredClone(value), at, writer };
    this.newest.set(version, at);
    if (file === "bookmarks.json") this.hearBookmark(change, version);
    if (!this.windows) return;
    this.told = this.lately().filter((old) => file === "bookmarks.json" || old.file !== file || old.key !== key);
    this.told.push(change);
    this.tellWindows([change]);
  }

  /** This window's changes that another may have read the files too early for: not written yet, or just now. */
  private lately(): SharedChange[] {
    const waiting = (target: Target) => this.timers.has(target) || this.retryTimers.has(target) || this.failed.has(target);
    return this.told.filter(({ file, at }) => Date.now() - at < LATELY || waiting(file) || waiting(this.targetOf(file)));
  }

  /** One bookmark batch. False when this snapshot already contains it, or this batch was applied. */
  private noteBookmark(change: SharedChange, version: string): boolean {
    const id = `${version}@${change.at}`;
    if (this.seenBatch.has(id)) return false;
    this.seenBatch.add(id);
    this.bookmarkBatches.push(change);
    return true;
  }

  /**
   * Missing batches go on in the sender's order, even when a later one was already applied.
   * A move remembered from a flush renames the bookmarks it created and leaves a different
   * one on that path. A move that has not been through a flush renames every matching path,
   * which is how the list on screen was built.
   */
  private replayBookmarks() {
    const batches = this.bookmarkBatches.slice().sort((a, b) => a.at - b.at || (a.writer ?? "").localeCompare(b.writer ?? ""));
    let list = structuredClone(this.bookmarkBase) as unknown[];
    for (const batch of batches) list = this.replayBookmarkOps(list, batch.value as BookmarkOp[]);
    this.bookmarkList = list;
  }

  /**
   * Remember a contained title on every move that carried that bookmark.
   * The recorded title stays. Replay accepts the name the edit wrote as well,
   * including after the op has left the batch list. A stale snapshot that still
   * has the old name keeps matching the recorded title. The pair records this
   * bookmark's creation time and recorded title, so another bookmark does not
   * inherit the name.
   */
  private rememberTitleLinks(
    steps: readonly { op: BookmarkOp }[],
    identities: ReadonlyMap<BookmarkOp, readonly Record<string, unknown>[]>,
    contained: ReadonlySet<BookmarkOp>,
  ) {
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index];
      if (!step || step.op.op !== "move") continue;
      const known = identities.get(step.op);
      if (!known?.length) continue;
      const links = [...(this.titleLinks.get(step.op) ?? [])];
      let added = false;
      for (const item of known) {
        const paths = chainPathsAfter(item, step.op, steps, index, steps.length, identities);
        let title = recordedTitle(item.title);
        const seen = new Set<string>([title]);
        for (let later = index + 1; later < steps.length; later++) {
          const next = steps[later]?.op;
          if (!next || next.op !== "title" || !contained.has(next)) continue;
          const named = itemFromSig(next.item.sig);
          if (!named || recordedTitle(named.title) !== title || !sameCreatedBookmark(named, item)) continue;
          const namedPath = typeof named.path === "string" ? named.path : "";
          if (namedPath && !paths.has(namedPath)) continue;
          const result = shownTitle(next.title);
          const link = titleLinkOf(item, title, result);
          if (!links.some((old) => sameTitleLink(old, link))) {
            links.push(link);
            added = true;
          }
          if (seen.has(result)) break;
          seen.add(result);
          title = result;
        }
      }
      if (added) this.titleLinks.set(step.op, links);
    }
  }

  /** Title edits still in the replay list. A move uses them to recognise its own bookmark under the other title. */
  private pendingTitleOps(): Extract<BookmarkOp, { op: "title" }>[] {
    const out: Extract<BookmarkOp, { op: "title" }>[] = [];
    for (const change of this.bookmarkBatches) {
      for (const op of bookmarkOps(change)) if (op.op === "title") out.push(op);
    }
    return out;
  }

  /**
   * One batch applied to `list`. Remembered moves rename the identities still on that op.
   * A bookmark a later step superseded is not among them. Each identity is matched on its
   * own creation time and its own title chain, and each entry is used once. One entry
   * whose title the move did not record moves only when it is the single identity still
   * unmatched. A different title the move knew stays, including when it now shares the path.
   * Every other op is applied as written.
   */
  private replayBookmarkOps(list: unknown[], ops: readonly BookmarkOp[]): unknown[] {
    let current = list;
    for (const op of ops) {
      const created = op.op === "move" ? this.movedAs.get(op) : undefined;
      if (op.op !== "move" || !created?.length) {
        current = applyBookmarkOps(current, [op]);
        continue;
      }
      const titles = this.pendingTitleOps();
      const links = this.titleLinks.get(op);
      const identities = created.map((item) => ({ item, titles: replayTitleChain(item, titles, links) }));
      const here = itemsWithPath(current, op.from);
      const elsewhere: Record<string, unknown>[] = [];
      walkBookmarkItems(current, (item) => {
        if ((item.type === "file" || item.type === "folder") && item.path !== op.from) elsewhere.push(item);
      });
      const matched = matchIdentitiesOneToOne(identities, here, this.knownStrangers.get(op), elsewhere);
      const claimed = new Set(matched.values());
      current = mapBookmarkItems(current, (item) => claimed.has(item) ? { ...item, path: op.to } : item);
    }
    return current;
  }

  private hearBookmark(change: SharedChange, version: string): boolean {
    if (change.at <= (this.covered.get(version) ?? 0)) return false;
    const id = `${version}@${change.at}`;
    if (this.seenBatch.has(id)) return false;
    // A removal (or other op) the snapshot already contains is no longer in the replay list, but it
    // still outranks an older op on that bookmark that shows up only now.
    const kept = this.withoutSupersededBookmarkOps(change);
    if (!kept) {
      this.seenBatch.add(id);
      return false;
    }
    if (!this.noteBookmark(kept, version)) return false;
    this.newest.set(version, Math.max(this.newest.get(version) ?? 0, change.at));
    this.replayBookmarks();
    return true;
  }

  /** Take another window's change. False when this one has a newer value, or the batch was already applied. */
  private hear(change: SharedChange): boolean {
    const { file, key, value, at, writer } = change;
    const version = `${file}/${writer ?? key}`;
    if (file === "bookmarks.json") return this.hearBookmark(change, version);
    if (at <= (this.newest.get(version) ?? 0)) return false;
    this.newest.set(version, at);
    this.told = this.told.filter((old) => old.file !== file || old.key !== key);
    if (file === "hotkeys.json") this.hotkeyMap = withEntry(this.hotkeyMap, key, (value as StoredHotkey[] | undefined) ?? null);
    else if (file === "types.json") this.typeMap = withEntry(this.typeMap, key, (value as string | undefined) ?? null);
    else this.values.get(file)![key] = value;
    return true;
  }

  /** Change one setting. Invalid values are refused (returns false). */
  set<F extends FileName, K extends keyof SettingsOf<F> & string>(file: F, key: K, value: SettingsOf<F>[K]): boolean {
    const spec = FILES[file] as Record<string, { valid(v: unknown): boolean }>;
    if (!spec[key]?.valid(value)) return false;
    // A closing window takes no change; the page's own input is stopped then (S1208 RA review r8).
    if (editsFrozen()) return false;
    const values = this.values.get(file)!;
    if (JSON.stringify(values[key]) === JSON.stringify(value)) return true;
    values[key] = value;
    this.changed(file, key);
    return true;
  }

  /** Set a command's hotkeys; null puts back its defaults. */
  setHotkeys(id: string, hotkeys: StoredHotkey[] | null) {
    if (editsFrozen()) return;
    this.hotkeyMap = withEntry(this.hotkeyMap, id, hotkeys);
    this.changed("hotkeys.json", id, hotkeys ?? undefined);
  }

  /** Choose a property name's type for the vault; null makes it automatic again. */
  setPropertyType(key: string, type: string | null) {
    if (editsFrozen()) return;
    if ((this.typeMap[key] ?? null) === type) return;
    this.typeMap = withEntry(this.typeMap, key, type);
    this.changed("types.json", key, type ?? undefined);
  }

  /** Add, remove or move bookmarks. The change is replayed onto the file as it is when written. */
  editBookmarks(ops: BookmarkOp[]) {
    if (!ops.length) return;
    const next = applyBookmarkOps(this.bookmarkList, ops);
    // Nothing could be done with the list as it is on screen: nothing to replay later either.
    if (next === this.bookmarkList && ops.every(isTreeOp)) return;
    this.bookmarkList = next;
    if (this.obsidian) this.stage("bookmarks.json", { values: new Map(), bookmarks: ops });
    this.share("bookmarks.json", "items", ops);
    this.changed("bookmarks.json", "items");
  }

  /**
   * .grove files whose latest text has not reached disk, for the vault handoff. An .obsidian
   * file's edits are in the handoff's durable record already (its lane), from when each was made.
   */
  pendingText(): { name: Target; text: string }[] {
    const files = new Set<Target>([...this.timers.keys(), ...this.retryTimers.keys(), ...this.failed]);
    const out: { name: Target; text: string }[] = [];
    for (const name of files) {
      if (sharedOf(name)) continue;
      const text = this.snapshot(name);
      if (text !== null) out.push({ name, text });
    }
    return out;
  }

  /**
   * True when a settings change has not reached disk and would be lost with the page: a .grove
   * file's, or an .obsidian edit that isn't in the durable record (one that is waits there).
   */
  hasUnsaved(): boolean {
    const vault = pageVault() || backendRoot();
    for (const file of new Set<Target>([...this.timers.keys(), ...this.retryTimers.keys(), ...this.failed])) {
      const shared = sharedOf(file);
      if (!shared || !obsidianDurable(vault, shared)) return true;
    }
    return false;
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

  /** Put edits to one .obsidian file in its durable lane, behind any older ones. */
  private stage(file: SharedFile, edits: Changes) {
    if (stageObsidianEdits(pageVault() || backendRoot(), file, edits)) return;
    console.warn(`Settings: could not record the change to .obsidian/${file}; it is kept in this window until written`);
    this.tell(file, "storage", [
      `Grove couldn't keep this change to .obsidian/${file} in its storage (it may be full).`,
      "It applies here and Grove keeps trying to save it; if you close Grove before it is saved, Grove asks first.",
    ]);
  }

  /** Show a failure once per file and kind, until that file saves again. */
  private tell(file: SharedFile, kind: string, lines: string[]) {
    const told = this.refused.get(file) ?? new Set<string>();
    if (told.has(kind)) return;
    told.add(kind);
    this.refused.set(file, told);
    notice(lines);
  }

  /** Where a shared file's Obsidian settings are written: Obsidian's file in an Obsidian vault. */
  private targetOf(file: SettingsFile): Target {
    return this.obsidian && isSharedFile(file) ? `${OBSIDIAN}${file}` : file;
  }

  /**
   * Tell the listeners at once, and write the file a moment later: Obsidian's
   * file for one of Obsidian's settings in an Obsidian vault, .grove's otherwise.
   * `value` is what an Obsidian merge writes for the key (undefined removes it).
   */
  private changed(settingsFile: SettingsFile, key: string, value: unknown = (this.values.get(settingsFile as FileName) ?? {})[key]) {
    if (settingsFile !== "bookmarks.json") this.share(settingsFile, key, value);
    this.changes.emit(settingsFile, key);
    let file: Target = settingsFile;
    if (this.obsidian && isSharedKey(settingsFile, key)) {
      file = `${OBSIDIAN}${settingsFile as SharedFile}`;
      if (settingsFile !== "bookmarks.json") this.stage(settingsFile as SharedFile, { values: new Map([[key, value]]), bookmarks: [] });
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

  private retryLater(file: Target) {
    this.failed.add(file);
    if (this.timers.has(file) || this.retryTimers.has(file)) return;
    const n = this.retryAttempt.get(file) ?? 0;
    this.retryAttempt.set(file, n + 1);
    this.retryTimers.set(file, window.setTimeout(() => { void this.write(file); }, retryDelay(n)));
  }

  /** One attempt at an .obsidian file: its whole lane, oldest edit first, or kept for later. */
  private async writeObsidian(file: Target, shared: SharedFile, source: string): Promise<void> {
    const committed = shared === "bookmarks.json" ? this.versionsToRecord("bookmarks.json") : [];
    const result = await commitObsidianLane(source, shared);
    if (result === "queued") {
      // This page can't write that vault now; the edits wait in the durable record for it.
      if (obsidianDurable(source, shared)) this.parked(file);
      else this.retryLater(file);
      return;
    }
    if (result.ok) {
      if (!obsidianPending(source, shared)) {
        this.recordVersions(source, committed);
        if (shared === "bookmarks.json" && result.text && source === (pageVault() || backendRoot())) this.adoptBookmarks(result.text);
        this.landed(file);
      } else this.retryLater(file);
      return;
    }
    // Shown by reportObsidian, which every write of the file reaches (a replay's too).
    this.retryLater(file);
  }

  /** `${file}/${writer}`, or `${file}/${key}` when a bookmark batch has no sender. */
  private bookmarkVersion(change: SharedChange): string {
    return `${change.file}/${change.writer ?? change.key}`;
  }

  /**
   * The bookmarks as they were written: with what another window or Obsidian changed meanwhile, and without an
   * edit that could not be made on that (bookmarkTree.ts), which would else look done until the next start.
   *
   * That snapshot becomes the replay base. A batch the snapshot is known to cover is dropped only when the
   * snapshot actually contains that op's effect. A batch it does not cover stays and is replayed onto it,
   * so the next local or remote edit does not rebuild from the list read at load and throw away what was
   * just adopted. A covered rename that could not apply, because the bookmark was never on disk, stays too:
   * sharing an identity with it is not enough to drop the earlier add.
   *
   * A landed effect supersedes an earlier op only when replaying that op would undo it. A title and a
   * placement do not, so a saved rename leaves a pending move into a group in place. Presence and absence
   * do: a saved removal rejects an older add, and a re-add later in the same batch rejects the removal
   * before it. Order inside a batch is the op's index. Dropping a group remembers each group inside it,
   * so an older insert aimed at one of them is not played back at the root. A newer insert still applies.
   * Landing an insert does not remember the group under presence, so a second insert into that group stays.
   * When the written list is already the one on screen, the batches stay (replaying them onto that
   * snapshot would apply them twice), but a covered removal is still remembered, and so is a covered
   * placement and the path floor that records it. Otherwise a delayed older insert into a dropped
   * group changes what the group holds, and the drop no longer applies; an older removal of a placed
   * path replays first and the placement has nothing left to move. A placement is contained when
   * replaying it with every later op the snapshot contains leaves the snapshot as it is, so a
   * sibling inserted, added or placed after it does not cost it that floor. A sibling renamed
   * after that, through a chain of moves or inside a nested group, is followed to the path the
   * snapshot holds, and the placement keeps the floor. A placement into a
   * removed group, or into a group inside it, is rejected the same way as an insert. Any older op
   * that rewrites an entry taken with that group, or renames the group, is rejected too: it would
   * change what the drop held, or the entry the drop names. A descendant renamed before the drop
   * keeps each path it had, so an older edit of a former path is rejected and the rename still
   * replays when these batches rebuild the list the flush wrote. A different bookmark that reuses
   * the path a sibling was renamed away from, creation time included, does not hide that rename,
   * so the placement keeps its floor. A changed snapshot that already contains the group's removal
   * does not replay a rename that removal took, when the bookmark is gone and the file at the old
   * path is a different one: replaying it would rename that file. The same bookmark still there
   * is renamed, and so is a rename the drop did not take. A chain that still replays renames
   * that bookmark and leaves a different one that reused a path along the way. Adopting that
   * list again replays the chain by those remembered identities before refreshing them, so
   * the file on a path the chain passed is not recorded as one the later move created, and a
   * further adoption still leaves it. The same holds for one rename of a path another file
   * shares. A bookmark the move created that this list does not hold stays remembered, so the
   * next replay does not rename whatever file is on that path. Retiring that rename checks
   * every bookmark it remembers, not only the ones this reconstruction moved. One that is
   * back on the old path keeps it, including after it had disappeared, unless that bookmark's
   * own later move brought it back there: that path is then where the rename ended. It is retired when
   * every remembered bookmark is at the new path, or a removal the snapshot contains took
   * it. A chain walks those renames from the last one back. A later rename this snapshot
   * consumed still counts for a bookmark that rename carried, so the earlier one is retired
   * once every bookmark it remembers reached its own later destination or was taken by the
   * drop. A later rename that carried only one of them does not aim the others. A survivor
   * the later rename has not contained keeps the earlier one. A covered drop that leaves the replay while
   * that rename is still open is remembered by the move that carried each bookmark, so a
   * later snapshot can still account for that op. The chain is fixed then. It is not rebuilt
   * from paths, so another arrival at the same path is not part of it. A file the drop
   * took at another path does not, even when the creation time is the same or both are
   * missing. The drop is not replayed. It is forgotten once the rename is retired, or once
   * the dropped group or that bookmark is back on a path its own chain recorded, and an
   * identical snapshot forgets it too. A different file with the same creation time, or with
   * none, is not that return. A rename is superseded by the chain that carried its bookmarks,
   * not by a path it used. A later rename that shares a path, one that ends there, or an add
   * or removal of another file on that path, does not retire an earlier chain that is still
   * open. A bookmark that chain carried whose later step has landed is dropped from the
   * rename, and the others stay on it. The path floor that rejects an older removal stays
   * on the path that rename landed on. A drop floors a descendant's path on the chain that
   * carried that bookmark, and on
   * the path alone. The chain stops at a gap, so an insert of another bookmark on a path
   * the chain left is not that chain. A file outside the paths that chain recorded is
   * not that gap either, even when it shares a creation time or has none. A move the
   * replay base did not show still carries the bookmark the previous step left there,
   * when the snapshot holds that bookmark at the new path and not at the old one.
   * Otherwise it would rename every file on the path. A remembered move of another bookmark that only shares
   * the path is not rejected. A move with no chain still is, and so is an older edit of the
   * bookmark the drop took. The former-path floor uses that same walk, so a gap does not
   * raise a member floor for an earlier bookmark that only shares a creation time.
   * A title supersedes another title only for the same bookmark, and containment uses that
   * same identity, including after a rename. A title that is still open is judged after the
   * covered move has aimed it at the path the snapshot holds, and its place in the batch stays
   * the one it was delivered with. A new object built for that aim keeps the stamp, so a pass
   * that already removed earlier ops does not give it their place. A title the snapshot contains is floored on that landed
   * identity as well as on the path the op named, so an older title that already names the
   * destination loses. The path, query or url still carries that title, so an older removal
   * of the path loses, and a drop of a different bookmark that only shares it does not.
   * A drop rejects another drop only for the same bookmark. A rename rejects a drop only for
   * a bookmark it carried, not for a different file already at the path it landed on. The
   * floor names the title that move carried, so two bookmarks that share a creation time,
   * or that both have none, do not retire each other's drops. On a
   * shared path, query or url the drop's own effect still rejects an older add, an older
   * path-wide removal, or an unrecorded move. A removal that really clears the path still
   * rejects an older drop.
   * A placement floor is per bookmark, creation time included, so another file
   * with the same path keeps a move of its own.
   */
  private adoptBookmarks(text: string) {
    const { items } = JSON.parse(text) as { items?: unknown };
    if (!Array.isArray(items)) return;
    const before = JSON.stringify(this.bookmarkList);
    // The list on screen is already this snapshot, so the batches still rebuild it. Replaying them onto it would apply them twice.
    // A covered removal still leaves its absence floor, including every group inside a drop and each entry those groups held.
    // A covered placement leaves its floor too, and the path floor, so an older removal cannot delete it. A later sibling op is part of that.
    // A rename of that sibling is followed to the path the file holds, including when a different bookmark now sits on the path it left.
    // A drop also remembers the paths a descendant had before it was renamed. On a changed snapshot that rename is not replayed once the drop has taken the bookmark.
    // The batches stay. A group or bookmark that has come back still leaves the remembered drop, so a later disappearance is not that one.
    if (before === JSON.stringify(items)) {
      const { coveredDrops } = this.noteCoveredBookmarkFloors(items, true);
      const keptOps = new Set<BookmarkOp>();
      for (const change of this.bookmarkBatches) {
        for (const op of bookmarkOps(change)) keptOps.add(op);
      }
      this.retainCoveredRemovals(items, keptOps, coveredDrops);
      return;
    }
    this.bookmarkBatches = this.uncoveredBookmarkBatches(items);
    this.bookmarkBase = structuredClone(items) as unknown[];
    this.replayBookmarks();
    if (JSON.stringify(this.bookmarkList) !== before) this.changes.emit("bookmarks.json", "items");
  }

  /** True when replaying `op` would undo a covered effect the snapshot was shown to contain. */
  private bookmarkOpSuperseded(change: SharedChange, op: BookmarkOp, index: number): boolean {
    const order = this.bookmarkOrder(change, op, index);
    const effects = effectsOf(op);
    const blocked = (key: string, removalOnly: boolean, except?: ReadonlySet<BookmarkEffect>) => {
      const floors = this.bookmarkFloor.get(key);
      if (!floors) return false;
      for (const [landed, floor] of floors) {
        if (removalOnly && landed !== "absence") continue;
        if (except?.has(landed)) continue;
        // A removed destination rejects a placement as well as an insert. A removal of the bookmark
        // itself does not: absence does not supersede placement on the bookmark's own key.
        const undone = (earlier: BookmarkEffect) => effectSupersedes(landed, earlier) || (removalOnly && earlier === "placement");
        if (bookmarkOrderBefore(order, floor) && effects.some(undone)) return true;
      }
      return false;
    };
    // A remembered rename is superseded by a later step of the chain that carried its bookmarks.
    // A path it used is not that chain: another rename, or an add or removal of a different file
    // on that path, does not retire it while one of its bookmarks is still on the old path.
    // A move with no recorded chain keeps the path check, so an older path-wide edit still loses.
    if (op.op === "move") {
      if (this.moveSuperseded(change, op, index)) return true;
    } else if (op.op === "title") {
      // Title versus title is the bookmark, not the path, query or url it shares.
      // The caller passes the sig after a covered move has retargeted it. The batch index
      // stays the op's own, so a later clear of that same bookmark still wins.
      if (titleIdentityKeys(op.item.sig).some((key) => blocked(key, false))) return true;
    } else if (op.op === "drop") {
      // A title, a placement, or another drop of this bookmark rejects it. A rename rejects
      // it only for a bookmark that rename carried. The path floor names the title that
      // move carried, and a drop's absence floor names that same title, at the path the
      // drop names. A different bookmark that shares the creation time, or shares having
      // none, still drops. The path, query or url the rename landed on is shared, so this
      // check does not read `path` there. Absence on that shared key is a removal of every
      // plain bookmark there, and it still rejects this drop.
      if (titleIdentityKeys(op.item.sig).some((key) => blocked(key, false))) return true;
      if (placementKeys(op.item.sig).some((key) => blocked(key, false))) return true;
      const named = itemFromSig(op.item.sig);
      const namedPath = named && typeof named.path === "string" ? named.path : "";
      if (named && namedPath && blocked(dropPathKey(named, namedPath), false)) return true;
      if (bookmarkOpKeys(op).some((key) => blocked(key, false, DROP_SHARED_SKIP))) return true;
    } else if (bookmarkOpKeys(op).some((key) => blocked(key, false))) return true;
    // The group an insert or a placement names is shared with every sibling aimed there.
    // Only a removal of that group rejects it, including a group nested inside a drop.
    // Absence does not otherwise supersede a placement, so the destination check does that itself.
    const removal = destinationRemovalKey(op);
    if (removal !== null && blocked(removal, true)) return true;
    // Anything older that rewrites an entry a drop took changes what that group held, so the drop's
    // holds no longer match and the group comes back. A title, a place, a removal, a move or a drop
    // of the entry. The entry's own key does not carry that: absence there does not reject a placement.
    // An insert is rejected by the destination check above: it changes the group by aiming at it.
    // A title of the removed group itself changes the entry the drop names, and the drop misses it.
    // A remembered move is matched on the chain that carried it. The path alone would also reject
    // a move of a different bookmark that only used that path. A move with no chain keeps the path.
    const olderAbsence = (key: string) => {
      const floor = this.bookmarkFloor.get(key)?.get("absence");
      return !!floor && bookmarkOrderBefore(order, floor);
    };
    if (op.op === "move") {
      if (this.moveMemberPathSuperseded(op, olderAbsence)) return true;
    } else if (descendantMutationKeys(op).some(olderAbsence)) return true;
    if (op.op !== "title") return false;
    const named = groupRemovalKey(itemFromSig(op.item.sig));
    return named !== null && olderAbsence(named);
  }

  /** `change` without ops a covered effect already supersedes, or null when nothing is left. */
  private withoutSupersededBookmarkOps(change: SharedChange): SharedChange | null {
    const all = bookmarkOps(change);
    const ops = all.filter((op, index) => !this.bookmarkOpSuperseded(change, op, index));
    if (!ops.length) return null;
    return ops.length === all.length ? change : { ...change, value: ops };
  }

  private bookmarkOrder(change: SharedChange, op: BookmarkOp, index: number): BookmarkOrder {
    return { at: change.at, writer: change.writer ?? "", index: bookmarkOpIndexOf(op, index) };
  }

  /** Remember that `op` landed, so a later-heard older op of a conflicting effect can be rejected. */
  private raiseBookmarkFloor(change: SharedChange, op: BookmarkOp, index: number) {
    const order = this.bookmarkOrder(change, op, index);
    if (op.op === "move") {
      // The chain, so a later step of the same bookmarks supersedes this one. The path the
      // bookmarks landed on, so an older removal of that path still loses. An intermediate
      // path is not floored: another chain that used it is not this one. Each bookmark the
      // move carried is floored on the title it carried, at the path it left and the path
      // it landed on, so an older drop of that bookmark loses and a drop of a different
      // bookmark at the destination does not. Two that share a creation time, or that both
      // have none, do not share that floor when their titles differ.
      const keys = this.moveIdentityKeys.get(op);
      if (keys?.length) this.raiseEffectFloor(keys, ["path"], order);
      const landed = this.moveLandedPaths.get(op);
      const paths = landed?.length ? landed : [op.to];
      this.raiseEffectFloor(paths.map((path) => pathKey(path)), ["path"], order);
      const carried = movedDropKeys(op, this.movedAs.get(op) ?? []);
      if (carried.length) this.raiseEffectFloor(carried, ["path"], order);
      return;
    }
    if (op.op === "drop") {
      // Drop versus drop is this bookmark. The title stays on the key, so a different
      // bookmark that shares the creation time, or shares having none, does not lose.
      // A different creation time, or a missing one against a present one, does not share it.
      const named = itemFromSig(op.item.sig);
      const namedPath = named && typeof named.path === "string" ? named.path : "";
      if (named && namedPath) this.raiseEffectFloor([dropPathKey(named, namedPath)], ["absence"], order);
      const shared: string[] = [];
      const own: string[] = [];
      for (const key of bookmarkOpKeys(op)) (sharedBookmarkKey(key) ? shared : own).push(key);
      // The shared path, query or url still rejects an older add, a path-wide removal, or an
      // unrecorded move. The effect is not absence, so another drop of a different bookmark
      // is not rejected with them. A group key is already one group, and keeps absence.
      if (shared.length) this.raiseEffectFloor(shared, ["drop"], order);
      if (own.length) this.raiseEffectFloor(own, ["absence"], order);
      return;
    }
    this.raiseEffectFloor(bookmarkOpKeys(op), effectsOf(op), order);
    // Placement-versus-placement uses the creation key. The path key still carries the effect so an
    // older removal of that path cannot delete the bookmark the place just landed.
    if (op.op === "place") this.raiseEffectFloor(refKeys(op.item.sig), effectsOf(op), order);
    // Title versus title uses the bookmark. The path, query or url key above still carries
    // the title, so an older removal of that path loses.
    if (op.op === "title") this.raiseEffectFloor(titleIdentityKeys(op.item.sig), ["title"], order);
  }

  /** True when a later step has already raised `path` on this bookmark's chain. */
  private chainPathSuperseded(key: string, order: BookmarkOrder): boolean {
    const floor = this.bookmarkFloor.get(key)?.get("path");
    return !!floor && bookmarkOrderBefore(order, floor);
  }

  /**
   * True when a later step of every chain this move still carries has already landed.
   * One bookmark with no later step keeps the op. A bookmark that has one is removed
   * from the op by `retireSupersededMoveIdentities`, so this check does not have to
   * drop the op to stop that bookmark being replayed.
   * Nothing recorded yet: an older path-wide move loses to a later effect on either path.
   */
  private moveSuperseded(change: SharedChange, op: Extract<BookmarkOp, { op: "move" }>, index: number): boolean {
    const order = this.bookmarkOrder(change, op, index);
    const keys = this.moveIdentityKeys.get(op);
    if (keys?.length) return keys.every((key) => this.chainPathSuperseded(key, order));
    return [op.from, op.to].some((path) => {
      const floors = this.bookmarkFloor.get(pathKey(path));
      if (!floors) return false;
      for (const [landed, floor] of floors) {
        if (!bookmarkOrderBefore(order, floor)) continue;
        if (effectSupersedes(landed, "path")) return true;
      }
      return false;
    });
  }

  /**
   * A drop's absence floor on a descendant's path rejects this move only on a chain that
   * carried that descendant. The floor is recorded for the bookmark the list held, so a drop
   * of a different bookmark that later used the path does not match, whether or not the
   * creation times agree. Nothing recorded: the move renames every file on the path, so the
   * path floor still applies.
   */
  private moveMemberPathSuperseded(op: Extract<BookmarkOp, { op: "move" }>, olderAbsence: (key: string) => boolean): boolean {
    const chains = this.moveIdentityKeys.get(op);
    if (chains?.length) return chains.some((chain) => olderAbsence(memberPathChainKey(chain, op.from)));
    return olderAbsence(memberPathKey(op.from));
  }

  /**
   * Record which chain each move carried, and where a contained move's bookmarks ended.
   * The chain is the earliest move `carryLineage` still includes, so a gap on the path
   * starts a new chain. The key names that bookmark too: one move can carry several, and a
   * later step floors only the ones it carried. `retireSupersededMoveIdentities` then drops
   * those bookmarks from the op. A later adoption uses that key instead of the path.
   */
  /**
   * Earliest recorded move of this bookmark. The list walk stops when the file
   * was already at the path a rename left, so a later step looks like a new chain
   * and its floor misses the rename that still remembers the bookmark. Following
   * the recorded moves, same creation time and same recorded title, keeps that
   * rename on the chain the landing floors. The spelling is the title: a trim
   * of it is a different bookmark and does not bridge. A different bookmark that
   * only arrives on a path this chain already reaches does not join, so its
   * rename does not take the chain key the landing floors.
   */
  private recordedChainRoot(
    steps: readonly ReplayStep[],
    index: number,
    item: Record<string, unknown>,
    fallback: BookmarkOp,
  ): BookmarkOp {
    const titled = recordedTitle(item.title);
    const start = steps[index]?.op.op === "move" ? steps[index].op.from : "";
    // The chain already rejects an arrival from outside while this bookmark
    // reached the same path. Same creation time and an empty title still match
    // that other file, and bridging to it would put both renames on one key.
    const chain = bookmarkChain(steps, item, start, this.movedAs);
    let root = fallback;
    let cursor = index;
    let path = start;
    while (path) {
      let found = -1;
      for (let earlier = cursor - 1; earlier >= 0; earlier--) {
        const op = steps[earlier]?.op;
        if (!op || op.op !== "move" || op.to !== path || !chain.moves.has(op)) continue;
        const known = this.movedAs.get(op);
        if (!known?.some((made) => sameCreatedBookmark(made, item) && recordedTitle(made.title) === titled)) continue;
        found = earlier;
        break;
      }
      if (found < 0) break;
      const prior = steps[found];
      if (!prior || prior.op.op !== "move") break;
      const priorItem = (this.movedAs.get(prior.op) ?? []).find((made) => sameCreatedBookmark(made, item) && recordedTitle(made.title) === titled);
      const lineage = priorItem ? carryLineage(steps, found, priorItem, this.movedAs) : [];
      root = lineage[0]?.op ?? prior.op;
      cursor = found;
      path = prior.op.from;
    }
    return root;
  }

  private rememberMoveLineage(
    steps: readonly { op: BookmarkOp; before: unknown[]; after: unknown[] }[],
    landedOps: ReadonlySet<BookmarkOp>,
  ) {
    this.moveIdentityKeys.clear();
    this.moveLandedPaths.clear();
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index];
      if (step.op.op !== "move") continue;
      const known = this.movedAs.get(step.op) ?? [];
      if (!known.length) continue;
      const keys: string[] = [];
      const landed = new Set<string>();
      for (const item of known) {
        const lineage = carryLineage(steps, index, item, this.movedAs);
        const root = this.recordedChainRoot(steps, index, item, lineage[0]?.op ?? step.op);
        const key = this.moveChainKey(root, item, steps);
        if (!keys.includes(key)) keys.push(key);
        if (!landedOps.has(step.op)) continue;
        let path = step.op.to;
        for (const entry of lineage) {
          if (entry.op === step.op) continue;
          const at = steps.findIndex((candidate) => candidate.op === entry.op);
          if (at <= index || !landedOps.has(entry.op)) continue;
          if (entry.from === path) path = entry.to;
        }
        landed.add(path);
      }
      if (keys.length) this.moveIdentityKeys.set(step.op, keys);
      if (landed.size) this.moveLandedPaths.set(step.op, [...landed]);
    }
  }

  private raiseEffectFloor(keys: readonly string[], effects: readonly BookmarkEffect[], order: BookmarkOrder) {
    for (const key of keys) {
      let floors = this.bookmarkFloor.get(key);
      if (!floors) this.bookmarkFloor.set(key, floors = new Map());
      for (const effect of effects) {
        const prev = floors.get(effect);
        if (!prev || bookmarkOrderBefore(prev, order)) floors.set(effect, order);
      }
    }
  }

  /**
   * Remember covered effects `snapshot` contains, walking batches in replay order.
   * `absenceAndPlacementOnly` stores removals and placements, and nothing else. An identical snapshot
   * keeps its batches. Removal floors stop a delayed insert from undoing a drop. A placement floor,
   * and the path floor recorded with it, stop an older removal from deleting the bookmark that place
   * landed. Every later op the snapshot contains is counted with the earlier place, so the earlier
   * floor is not lost when a sibling insert, add or place lands after it, nor when that sibling is
   * renamed afterwards. A drop remembers the paths its descendants had before those renames.
   * A rename consumed by a removal the snapshot contains is returned beside those ops, so a changed
   * snapshot does not replay it onto a different bookmark at the old path. The batches that rebuild
   * an identical list are left as they are, and that rename still runs there. Remembered moves are
   * replayed by identity on the way through, and the memory is refreshed from that. A file that
   * reused a path is not added to it. An identity this list does not hold is not dropped from it.
   * Containment of a rename uses that whole memory. A reconstruction that moved only some of
   * the bookmarks does not retire it while another remembered bookmark is still unaccounted for.
   * After that judgment, a bookmark a later step has superseded is removed from the memory.
   * The op stays while another bookmark is unresolved, and the next replay does not move
   * the one that was removed.
   * A chain is judged from its last rename back, so an earlier rename follows one a covered
   * drop already consumed. A survivor that later rename has not contained keeps the earlier one.
   * A covered drop this snapshot contains is returned as well, each bookmark tied to the
   * move ops that carried it, in chain order, so the caller can remember that lineage
   * after the drop leaves the replay list. A later pass does not derive the chain again.
   * A contained rename records its floor on that chain and on the path its bookmarks
   * landed on, so a later op that only shares a path does not retire a chain still open.
   * A contained drop records each descendant path on the chain that carried that bookmark
   * as well as on the path, so a remembered move of another bookmark is not rejected.
   */
  private noteCoveredBookmarkFloors(snapshot: unknown[], absenceAndPlacementOnly: boolean): { contained: Set<BookmarkOp>; consumed: Set<BookmarkOp>; coveredDrops: CoveredRemoval[]; retargeted: Map<BookmarkOp, BookmarkOp> } {
    const coveredAt = (change: SharedChange) => change.at <= (this.covered.get(this.bookmarkVersion(change)) ?? 0);
    const ordered = this.bookmarkBatches.slice().sort((a, b) => a.at - b.at || (a.writer ?? "").localeCompare(b.writer ?? ""));
    // The list the window held, so a covered op can be told from one that never applied.
    // Uncovered batches are walked too: a later op the snapshot contains still explains an earlier place.
    let memory = structuredClone(this.bookmarkBase) as unknown[];
    const steps: { change: SharedChange; op: BookmarkOp; index: number; before: unknown[]; after: unknown[]; covered: boolean }[] = [];
    for (const change of ordered) {
      const ops = bookmarkOps(change);
      const covered = coveredAt(change);
      let cursor = memory;
      for (let index = 0; index < ops.length; index++) {
        const op = ops[index];
        const before = structuredClone(cursor) as unknown[];
        // The same replay a later adoption will run. A path-wide apply would rename a file that
        // reused this path, and the refresh below would then remember that file as this move's.
        const after = this.replayBookmarkOps(structuredClone(cursor) as unknown[], [op]);
        steps.push({ change, op, index, before, after, covered });
        cursor = after;
      }
      memory = cursor;
    }
    // Refresh the memory before judging the snapshot, so containment sees every bookmark the
    // move still remembers. The reconstruction's own `created` set is only who was here this time.
    const remembered = this.movedAs;
    let identities = new Map<BookmarkOp, readonly Record<string, unknown>[]>();
    for (const step of steps) {
      if (step.op.op !== "move") continue;
      const created = createdByMove(step.before, step.after, step.op);
      const observed: TitleLink[] = [];
      identities.set(step.op, retainedMoveIdentities(remembered.get(step.op), created, observed));
      if (!observed.length) continue;
      const prior = this.titleLinks.get(step.op) ?? [];
      const added = observed.filter((link) => !prior.some((old) => sameTitleLink(old, link)));
      if (added.length) this.titleLinks.set(step.op, [...prior, ...added]);
    }
    identities = inheritedMoveIdentities(steps, identities, snapshot);
    this.movedAs = identities;
    const rememberedStrangers = this.knownStrangers;
    const titleOps = steps.flatMap((step) => (step.op.op === "title" ? [step.op] : []));
    const strangers = new Map<BookmarkOp, readonly Record<string, unknown>[]>();
    for (const step of steps) {
      if (step.op.op !== "move") continue;
      const known = identities.get(step.op) ?? [];
      if (!known.length) continue;
      // A pending title renames a stranger in the reconstruction and not in a stale
      // snapshot. Both names are that same file, so neither is this move's retitle.
      const next = expandStrangerTitles(retainedStrangers(rememberedStrangers.get(step.op), strangersIn(step.before, known, titleOps)), titleOps);
      if (next.length) strangers.set(step.op, next);
    }
    this.knownStrangers = strangers;
    const landedOps = effectsContained(steps, snapshot, identities, strangers, this.titleLinks);
    this.rememberMoveLineage(steps, landedOps);
    const contained = new Set<BookmarkOp>();
    for (const step of steps) {
      if (!step.covered || !landedOps.has(step.op)) continue;
      contained.add(step.op);
      // Placements too: an identical snapshot used to remember only removals, so an older removal
      // of the placed path replayed first and the placement lost its target.
      if (!absenceAndPlacementOnly || effectsOf(step.op).includes("absence") || step.op.op === "place") this.raiseBookmarkFloor(step.change, step.op, step.index);
      // A title the snapshot holds only after a covered move floors that landed identity too.
      // The op itself named the path from before the move. An older title that already names
      // the destination has to meet this floor, or it replaces the title that landed.
      // The moves are the covered ones, the same set a retarget follows. An identical snapshot
      // does not floor titles: its batches stay and rebuild the list.
      if (!absenceAndPlacementOnly && step.op.op === "title") {
        const at = steps.indexOf(step);
        const laterMoves: BookmarkOp[] = [];
        for (let after = at + 1; after < steps.length; after++) {
          const next = steps[after];
          if (next.op.op === "move" && next.covered && landedOps.has(next.op)) laterMoves.push(next.op);
        }
        const aimed = titleAimed(step.op, laterMoves, identities);
        if (aimed !== step.op && titleMatches(aimed, snapshot)) {
          const order = this.bookmarkOrder(step.change, step.op, step.index);
          this.raiseEffectFloor(titleIdentityKeys(aimed.item.sig), ["title"], order);
          this.raiseEffectFloor(bookmarkOpKeys(aimed), ["title"], order);
        }
      }
      // The group is gone, and so is every group it held. An older insert into one of them would
      // otherwise land at the root, because the target is no longer there. Every entry inside is
      // remembered too, so an older edit cannot change what the drop held: a place, a title, a
      // removal, a move or a drop of one of those entries. Paths a descendant had before a rename
      // are remembered at that rename's order, so an older edit of the path it left does not
      // run ahead of the rename. The batches that rebuild an identical list still include it.
      if (step.op.op === "drop") {
        const order = this.bookmarkOrder(step.change, step.op, step.index);
        this.raiseEffectFloor(descendantGroupKeys(step.before, step.op), ["absence"], order);
        this.raiseEffectFloor(removedGroupMemberKeys(step.before, step.op), ["absence"], order);
        // Both floors walk the chain `lineageBack` still includes. A gap stops it, so an
        // insert of another bookmark on a path this chain left is not that chain.
        const orderOf = (target: BookmarkOp): BookmarkOrder | null => {
          const found = steps.find((candidate) => candidate.op === target);
          return found ? this.bookmarkOrder(found.change, found.op, found.index) : null;
        };
        const dropAt = steps.indexOf(step);
        for (const floor of formerDescendantFloors(steps, dropAt, orderOf)) this.raiseEffectFloor(floor.keys, ["absence"], floor.order);
        // The same paths, on the chain that carried the descendant the list actually held.
        // A remembered identity that only shares a creation time is not that chain either.
        // The path keys above still reject a move that has no chain.
        for (const floor of carriedMemberPathFloors(steps, dropAt, orderOf, (root, member) => this.moveChainKey(root, member, steps))) {
          this.raiseEffectFloor(floor.keys, ["absence"], floor.order);
        }
      }
    }
    const coveredDrops: CoveredRemoval[] = [];
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index];
      if (step.op.op !== "drop" || !contained.has(step.op)) continue;
      coveredDrops.push({ op: step.op, taken: identitiesCoveredByDrop(steps, index, identities) });
    }
    // The lineage just recorded is evidence in this pass too. Consumption matches those ops
    // and does not search the step list for another rename that ended on the same path.
    const consumed = movesConsumedByCoveredRemoval(steps, landedOps, snapshot, identities, [...this.coveredRemovals, ...coveredDrops], strangers, this.titleLinks);
    // A title that is still open, whose bookmark a covered move has already carried, is aimed
    // at the path the snapshot holds. The move itself will not replay. Creation time stays on
    // the identity, so a different file that only shared the old path is not the target.
    const retargeted = new Map<BookmarkOp, BookmarkOp>();
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index];
      if (step.op.op !== "title" || contained.has(step.op)) continue;
      const later: Extract<BookmarkOp, { op: "move" }>[] = [];
      for (let after = index + 1; after < steps.length; after++) {
        const next = steps[after].op;
        if (next.op === "move" && contained.has(next)) later.push(next);
      }
      const aimed = retargetTitleAfterMoves(step.op, later, snapshot, identities);
      if (aimed !== step.op) retargeted.set(step.op, aimed);
    }
    // A title the snapshot already shows leaves the move's recorded name in place.
    // The pair is remembered, so replay accepts either name. Replacing the recorded
    // title would miss a stale file that still has it.
    this.rememberTitleLinks(steps, identities, landedOps);
    // Floors for this pass are already raised from the full memory. Replay after this
    // must not apply a bookmark whose later step landed while another bookmark keeps the op.
    this.retireSupersededMoveIdentities(steps);
    return { contained, consumed, coveredDrops, retargeted };
  }

  /**
   * A rename kept for the bookmarks that have no later step must not keep replaying the
   * ones that do. Drop those from `movedAs`, and drop their chain keys, so the next replay
   * and a member-path floor see only the bookmarks still on the op. The chain key is the
   * one `rememberMoveLineage` just recorded: the earliest move of that bookmark. When every
   * bookmark is superseded the op itself is dropped, and this memory is left in place so
   * that check still sees every key. Empty memory would make the next replay rename every
   * file on the path.
   */
  private retireSupersededMoveIdentities(
    steps: readonly { change: SharedChange; op: BookmarkOp; index: number; before: unknown[]; after: unknown[] }[],
  ) {
    // Decide every drop against the memory this pass recorded. Shortening an earlier
    // move first splits the chain: the next move then computes a new key, misses the
    // floor the landed step raised, and replays over that landing.
    const drops = new Map<BookmarkOp, { kept: Record<string, unknown>[]; keys: string[] }>();
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index];
      if (step.op.op !== "move") continue;
      const known = this.movedAs.get(step.op);
      const recorded = this.moveIdentityKeys.get(step.op);
      if (!known?.length || !recorded?.length) continue;
      const order = this.bookmarkOrder(step.change, step.op, step.index);
      const kept: Record<string, unknown>[] = [];
      const keys: string[] = [];
      let dropped = false;
      for (const item of known) {
        const lineage = carryLineage(steps, index, item, this.movedAs);
        const key = this.moveChainKey(lineage[0]?.op ?? step.op, item, steps);
        if (recorded.includes(key) && this.chainPathSuperseded(key, order)) {
          dropped = true;
          continue;
        }
        kept.push(item);
        if (recorded.includes(key) && !keys.includes(key)) keys.push(key);
      }
      if (!dropped || !kept.length || !keys.length) continue;
      drops.set(step.op, { kept, keys });
    }
    for (const [op, next] of drops) {
      this.movedAs.set(op, next.kept);
      this.moveIdentityKeys.set(op, next.keys);
    }
  }

  /**
   * The chain key for `item` on `root`, the earliest move of that bookmark.
   * The title is the one `root` recorded. A later retitle stays on that key, so
   * the later step still floors this bookmark and not a different one that only
   * shares the creation time, or shares having none.
   */
  private moveChainKey(root: BookmarkOp, item: Record<string, unknown>, steps: readonly { op: BookmarkOp }[]): string {
    return renameChainKey(root, item, this.chainTitle(root, item, steps));
  }

  /** Title `root` recorded for `item`. A later title of that same bookmark maps back to it. */
  private chainTitle(root: BookmarkOp, item: Record<string, unknown>, steps: readonly { op: BookmarkOp }[]): string {
    const current = recordedTitle(item.title);
    if (root.op !== "move") return current;
    const known = this.movedAs.get(root);
    if (!known?.length) return current;
    const same = known.filter((made) => sameCreatedBookmark(made, item));
    if (!same.length) return current;
    if (same.some((made) => recordedTitle(made.title) === current)) return current;
    if (same.length === 1) return recordedTitle(same[0]?.title);
    const edges = this.chainTitleEdges(item, steps);
    const linked = same.filter((made) => titleReachable(recordedTitle(made.title), current, edges));
    if (linked.length === 1) return recordedTitle(linked[0]?.title);
    return current;
  }

  /**
   * Title edits that belong to `item`.
   * A pending edit names the title it read and this creation time. The walk
   * that uses these edges starts from the recorded title, so a pending edit of
   * another title does not connect.
   * A landed edit is a pair remembered on a move. It counts only when it was
   * learned for this creation time and this recorded title. A different
   * bookmark does not lend its names, including one that shares the creation
   * time or shares having none.
   */
  private chainTitleEdges(item: Record<string, unknown>, steps: readonly { op: BookmarkOp }[]): [string, string][] {
    const edges: [string, string][] = [];
    for (const step of steps) {
      const op = step.op;
      if (op.op !== "title") continue;
      const named = itemFromSig(op.item.sig);
      if (!named || !sameCreatedBookmark(named, item)) continue;
      edges.push([recordedTitle(named.title), shownTitle(op.title)]);
    }
    for (const pairs of this.titleLinks.values()) {
      for (const pair of pairs) {
        if (!titleLinkMatches(pair, item)) continue;
        edges.push([pair.source, pair.result]);
      }
    }
    return edges;
  }

  /**
   * Keep a covered drop's bookmarks while a rename that still replays remembers one of them.
   * The drop is already out of the replay list, or is about to leave it. The rename it explains
   * is one the recorded chain names, the same move op, not a path that another file also used.
   * A bookmark or group that is back in `snapshot` is not kept: the removal no longer explains
   * it. A file is back only on a path its own chain recorded, so a different file with the same
   * creation time, or with none, does not clear it. An earlier or later rename that only reused
   * a path is not that chain. An identical snapshot calls this too, so a group that has come
   * back does not stay on record. With no recorded rename left that needs it, the evidence goes
   * too, so it cannot retire a later chain.
   */
  private retainCoveredRemovals(snapshot: unknown[], keptOps: ReadonlySet<BookmarkOp>, coveredDrops: readonly CoveredRemoval[]) {
    const seen = new Set<BookmarkOp>();
    const next: CoveredRemoval[] = [];
    for (const drop of [...this.coveredRemovals, ...coveredDrops]) {
      if (seen.has(drop.op)) continue;
      seen.add(drop.op);
      const taken = liveRemovalIdentities(drop, snapshot);
      if (!taken.length) continue;
      const explains = taken.some((member) => member.lineage.some((step) => {
        if (!keptOps.has(step.op)) return false;
        const known = this.movedAs.get(step.op);
        return known?.some((item) => sameCreatedBookmark(member.item, item));
      }));
      if (explains) next.push({ op: drop.op, taken });
    }
    this.coveredRemovals = next;
  }

  /**
   * Batches still to replay after a snapshot lands. A covered op is dropped only when its effect is in
   * the snapshot; that effect and its order are remembered. An earlier op is dropped only when it would
   * undo that effect, and its id stays seen so a redelivery cannot apply it. An op the snapshot does
   * not contain stays. A dropped group's nested groups are remembered with it. A rename that a removal
   * in the snapshot already took is dropped too, when the bookmark it renamed is gone: the file now at
   * the old path is a different one, and replaying the rename would change it. The same bookmark still
   * at that path keeps the rename, and so does one of several the rename remembers when this
   * reconstruction moved only the others. A bookmark a later step has superseded is no longer
   * one of those, so a replay does not move it while the others stay. The rename is dropped
   * once every remembered bookmark is at the new path or was taken by a removal the snapshot
   * contains. An earlier rename in
   * a chain is dropped the same way once a later consumed rename carried every survivor to
   * its destination, or the drop took them. One that later rename has not contained stays.
   * A covered drop removed here while such a rename stays is remembered by the bookmarks it
   * took and the move ops that carried them. A later snapshot accounts for those ops only.
   * The drop is not replayed, and the memory is dropped once the rename is retired or the
   * bookmark or its group is back on a path that chain recorded.
   */
  private uncoveredBookmarkBatches(snapshot: unknown[]): SharedChange[] {
    const coveredAt = (change: SharedChange) => change.at <= (this.covered.get(this.bookmarkVersion(change)) ?? 0);
    const { contained, consumed, coveredDrops, retargeted } = this.noteCoveredBookmarkFloors(snapshot, false);
    const kept: SharedChange[] = [];
    const keptOps = new Set<BookmarkOp>();
    for (const change of this.bookmarkBatches) {
      const all = bookmarkOps(change);
      const ops = all.filter((op, index) => {
        if (contained.has(op) || consumed.has(op)) return false;
        // Judge a retargeted title at the path the snapshot holds. The derived op carries the
        // stamp from the op that was delivered, so a pass that already removed earlier ops
        // does not give it their place. Moving it to the end would let it outrank the later edit it undoes.
        const judged = retargeted.get(op) ?? op;
        if (this.bookmarkOpSuperseded(change, judged, index)) return false;
        keptOps.add(op);
        return true;
      }).map((op) => retargeted.get(op) ?? op);
      if (coveredAt(change) && !ops.length) this.seenBatch.delete(`${this.bookmarkVersion(change)}@${change.at}`);
      const same = ops.length === all.length && ops.every((op, index) => op === all[index]);
      if (ops.length) kept.push(same ? change : { ...change, value: ops });
    }
    this.retainCoveredRemovals(snapshot, keptOps, coveredDrops);
    return kept;
  }

  /**
   * Kept copies a Grove that stopped mid-write left in .obsidian (another writer's version of a
   * file, config_io.rs): named once, never deleted or restored.
   */
  private async showKeptCopies() {
    let kept: string[];
    try {
      kept = (await api.readConfigVersioned(`${OBSIDIAN}app.json`)).kept ?? [];
    } catch {
      return;
    }
    const fresh = kept.filter((name) => !this.keptShown.has(name));
    if (!fresh.length) return;
    for (const name of fresh) this.keptShown.add(name);
    notice([
      `Grove was stopped while saving a setting, and kept another program's version of the file as ${fresh.join(", ")}.`,
      "Compare it with the file beside it and delete it when you are done. Grove never deletes or restores it.",
    ]);
  }

  /** Every outcome of a write of an .obsidian file, from this store or a replay: a failure shown once. */
  reportObsidian(shared: SharedFile, result: Committed) {
    if (result.ok) {
      this.refused.delete(shared);
      return;
    }
    console.warn(`Settings: .obsidian/${shared} not saved yet (${result.reason}): ${result.error}`);
    const kept = "It applies here, is kept for when the file can take it, and Grove tries again.";
    if (result.reason === "broken") {
      // Never overwrite a file Grove can't merge into safely: Obsidian would lose whatever it holds.
      this.tell(shared, `broken:${result.error}`, [`Grove didn't save this setting to Obsidian: ${result.error}.`, kept]);
    } else if (result.reason === "read") {
      this.tell(shared, "read", [`Grove couldn't read .obsidian/${shared} to save this setting into it: ${result.error}.`, kept]);
    } else if (result.reason === "write" && result.error.includes(NO_SAFE_REPLACE)) {
      this.tell(shared, "replace", [
        `Grove didn't save this setting to .obsidian/${shared}: this drive can't swap files in one step, so replacing the file could lose a change Obsidian makes at the same moment.`,
        "It applies here and stays kept in Grove, not written to Obsidian's file.",
      ]);
    } else if (result.reason === "write" && result.error.includes(KEPT_COPY)) {
      const named = result.error.split(": ").slice(1).join(": ");
      this.tell(shared, "kept", [`Another program changed .obsidian/${shared} while Grove saved it. ${named}.`, kept]);
    } else if (result.reason === "write") {
      this.tell(shared, "write", [`Grove couldn't write .obsidian/${shared}: ${result.error}.`, kept]);
    }
  }

  /** Nothing left for this page to do: the lane's durable record holds the edits. Not "saved". */
  private parked(file: Target) {
    if (this.timers.has(file)) return;
    this.failed.delete(file);
    this.retryAttempt.delete(file);
    const retry = this.retryTimers.get(file);
    if (retry) clearTimeout(retry);
    this.retryTimers.delete(file);
  }

  /** Nothing of `file` is waiting any more, and it is on disk. */
  private landed(file: Target) {
    if (this.timers.has(file)) return;
    this.failed.delete(file);
    this.retryAttempt.delete(file);
    const waiters = this.saveWaiters.get(file) ?? [];
    this.saveWaiters.delete(file);
    for (const resolve of waiters) resolve();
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
    const shared = sharedOf(file);
    if (shared) return this.writeObsidian(file, shared, source);
    if (writesSealed() || (pageVault() && backendRoot() !== pageVault())) {
      this.failed.add(file);
      const text = this.snapshot(file);
      if (text !== null) void writeVaultConfig(file, text, source);
      return;
    }
    const gen = this.generation.get(file) ?? 0;
    const committed = this.versionsToRecord(file);
    const text = this.snapshot(file)!;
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
    this.recordVersions(source, committed);
    this.settled(file, gen);
  }

  /**
   * Versions a successful write may record as covered. For bookmarks that is this window's own
   * writer only. Another window's live batch is in `newest` as soon as it is heard, but the
   * snapshot does not prove the earlier batches from that writer arrived. Recording Y's `at`
   * would make a late X look already covered.
   */
  private versionsToRecord(file: string): [string, number][] {
    const prefix = `${file}/`;
    const own = file === "bookmarks.json" && this.bookmarkWriter ? `bookmarks.json/${this.bookmarkWriter}` : null;
    const out: [string, number][] = [];
    for (const [key, at] of this.newest) {
      if (!key.startsWith(prefix)) continue;
      if (own && key !== own) continue;
      out.push([key, at]);
    }
    return out;
  }

  private recordVersions(source: string, committed: [string, number][]) {
    if (this.windows && committed.length) {
      try {
        const key = `grove-settings-versions:${source}`;
        const versions = JSON.parse(localStorage.getItem(key) ?? "{}");
        for (const [name, at] of committed) {
          const next = Math.max(versions[name] ?? 0, at);
          versions[name] = next;
          this.covered.set(name, Math.max(this.covered.get(name) ?? 0, next));
        }
        localStorage.setItem(key, JSON.stringify(versions));
      } catch { /* The vault was saved even if webview storage is unavailable. */ }
    }
  }

  /** The newest text is on disk (unless a newer change came in meanwhile). */
  private settled(file: Target, gen: number) {
    if ((this.generation.get(file) ?? 0) !== gen) return;
    this.landed(file);
  }

  /** A .grove file's text to write (null for an .obsidian one: those are written as edits). */
  private snapshot(file: Target): string | null {
    if (sharedOf(file)) return null;
    if (file === "hotkeys.json") return serializeHotkeys(this.hotkeyMap);
    if (file === "types.json") return serializeTypes(this.typeMap);
    if (file === "bookmarks.json") return JSON.stringify({ items: this.bookmarkList }, null, 2) + "\n";
    const name = file as FileName;
    const spec = this.obsidian ? groveOnly(name, FILES[name]) : FILES[name];
    return serialize(spec, this.values.get(name) as never, this.extras.get(name));
  }
}

const parseOr = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const bookmarkOps = (change: SharedChange): BookmarkOp[] => (Array.isArray(change.value) ? change.value as BookmarkOp[] : []);

type BookmarkEffect = "title" | "placement" | "presence" | "absence" | "path" | "drop";
type BookmarkOrder = { at: number; writer: string; index: number };

/**
 * Bumped when a vault is loaded. An op's index is remembered on the object so filtering a batch does
 * not renumber the ops that remain; a new load must not keep that index.
 */
let bookmarkEpoch = 0;
const bookmarkOpStamp = new WeakMap<BookmarkOp, { epoch: number; index: number }>();
/**
 * One id per earliest move of a carried chain. The op object keeps a path reuse on a different
 * chain. It is not enough on its own: one move can carry several bookmarks, and the key names
 * each of them so a later step that carried only one does not retire the others.
 */
let renameChainSerial = 0;
const renameChainIds = new WeakMap<BookmarkOp, number>();

function renameChainId(root: BookmarkOp): number {
  let id = renameChainIds.get(root);
  if (id == null) renameChainIds.set(root, (id = ++renameChainSerial));
  return id;
}

/**
 * The bookmark a chain carries, without the path: a chain changes the path.
 * Type, creation time and heading, as `sameCreatedBookmark` compares them.
 * A missing creation time does not match a present one. Two with none still differ by heading.
 * The title is not in this key. `retainedMoveIdentities` pairs a retitle by it.
 */
function carriedIdentityKey(item: Record<string, unknown>): string {
  const type = typeof item.type === "string" ? item.type : "";
  const sub = typeof item.subpath === "string" ? item.subpath : "";
  const ctime = item.ctime == null ? "none" : `${typeof item.ctime}:${String(item.ctime)}`;
  return JSON.stringify([type, ctime, sub]);
}

/**
 * One chain for one bookmark. The title is the one the earliest move recorded,
 * so a later step of Alpha does not floor Charlie when they share a creation
 * time, or both have none. A retitle keeps the earliest title, so the later
 * step still meets this key.
 */
function renameChainKey(root: BookmarkOp, item: Record<string, unknown>, title: string): string {
  return `rename-chain:${renameChainId(root)}:${carriedIdentityKey(item)}:${title}`;
}

/** `from` and `to` are two titles of one edit, in either direction, including through a chain of edits. */
function titleReachable(from: string, to: string, edges: readonly [string, string][]): boolean {
  if (from === to) return true;
  const seen = new Set<string>([from]);
  let frontier = [from];
  while (frontier.length) {
    const next: string[] = [];
    for (const title of frontier) {
      for (const [source, result] of edges) {
        const other = source === title ? result : result === title ? source : "";
        if (!other || seen.has(other)) continue;
        if (other === to) return true;
        seen.add(other);
        next.push(other);
      }
    }
    frontier = next;
  }
  return false;
}

function resetBookmarkOpEpoch() {
  bookmarkEpoch++;
}

/** The op's place in its batch the first time this load sees it. Filtering does not renumber it. */
function bookmarkOpIndexOf(op: BookmarkOp, index: number): number {
  const known = bookmarkOpStamp.get(op);
  if (known?.epoch === bookmarkEpoch) return known.index;
  bookmarkOpStamp.set(op, { epoch: bookmarkEpoch, index });
  return index;
}

/**
 * `derived` is `from` aimed somewhere else. It keeps `from`'s stamped index, including when
 * `from` was itself derived on an earlier pass. A pass that already removed earlier ops would
 * otherwise number `derived` by what remains.
 */
function carryBookmarkOpIndex<T extends BookmarkOp>(from: BookmarkOp, derived: T): T {
  const known = bookmarkOpStamp.get(from);
  if (known?.epoch === bookmarkEpoch) bookmarkOpStamp.set(derived, { epoch: known.epoch, index: known.index });
  return derived;
}

/** The order `replayBookmarks` applies ops in: batch time, writer, then the op's place in the batch. */
function bookmarkOrderBefore(a: BookmarkOrder, b: BookmarkOrder): boolean {
  if (a.at !== b.at) return a.at < b.at;
  const byWriter = a.writer.localeCompare(b.writer);
  if (byWriter !== 0) return byWriter < 0;
  return a.index < b.index;
}

/** What landed, and which earlier effects replaying would undo. Title and placement leave each other alone. */
function effectsOf(op: BookmarkOp): BookmarkEffect[] {
  if (op.op === "title") return ["title"];
  if (op.op === "place") return ["placement"];
  if (op.op === "add" || op.op === "insert") return ["presence"];
  if (op.op === "remove" || op.op === "drop") return ["absence"];
  return ["path"];
}

/**
 * Effects on a shared path, query or url that a drop does not treat as its own.
 * Title, placement and drop name one bookmark and are read from that bookmark's key.
 * Path is a rename that landed here. A drop of a bookmark that rename carried is read from
 * the placement key. Absence is not one of these: a removal clears every plain bookmark
 * on that path.
 */
const DROP_SHARED_SKIP: ReadonlySet<BookmarkEffect> = new Set(["title", "placement", "drop", "path"]);

function effectSupersedes(landed: BookmarkEffect, earlier: BookmarkEffect): boolean {
  if (landed === earlier) return true;
  if (landed === "presence") return earlier === "absence" || earlier === "path";
  if (landed === "absence") return earlier === "presence" || earlier === "path";
  if (landed === "path") return earlier === "presence" || earlier === "absence";
  // A removal would delete the titled or placed bookmark. A placement would not undo a title, or the reverse.
  if (landed === "title" || landed === "placement") return earlier === "absence";
  // A drop on a shared path, query or url. Another drop does not consult this effect.
  // It still beats an older add, a path-wide removal, or an unrecorded move.
  if (landed === "drop") return earlier === "presence" || earlier === "absence" || earlier === "path";
  return false;
}

/**
 * Identity of the bookmark an op changes. Ops that share one do not commute: an older add and a later
 * remove of the same path, a move's old and new paths, or two tree edits of one entry. An insert's or
 * a placement's destination group is not an identity. Siblings share it, and only a removal of that
 * group is checked there, including a group nested inside a drop. A placement is the bookmark
 * bookmarkTree would find for it: creation time and every field but the title. Another file that only
 * shares the path is not this one.
 */
function bookmarkOpKeys(op: BookmarkOp): string[] {
  if (op.op === "add") return [pathKey(op.item.path)];
  if (op.op === "remove") return [pathKey(op.path)];
  if (op.op === "move") return [pathKey(op.from), pathKey(op.to)];
  if (op.op === "insert") return itemKeys(op.item);
  if (op.op === "place") return placementKeys(op.item.sig);
  return refKeys(op.item.sig);
}

/**
 * The group an insert or a placement was aimed at, when that is not the entry itself.
 * A removal of that group rejects the op. The entry's own key is not a destination: a group
 * placed into itself is not rejected for naming its own removal.
 */
function destinationRemovalKey(op: BookmarkOp): string | null {
  if ((op.op !== "insert" && op.op !== "place") || !op.into) return null;
  const into = groupRemovalKey(itemFromSig(op.into.sig));
  if (!into) return null;
  const own = op.op === "insert" ? itemKeys(op.item) : refKeys(op.item.sig);
  if (own.includes(into)) return null;
  return into;
}

/** Identity of a group a drop removed, shared with an insert's or a placement's `into` ref. */
function groupRemovalKey(item: Record<string, unknown> | null): string | null {
  if (!item || item.type !== "group") return null;
  if (typeof item.ctime !== "number" && typeof item.ctime !== "string") return null;
  return `group:${String(item.ctime)}`;
}

/**
 * Floor keys for every entry inside a dropped group, nested groups included.
 * A placement names the entry by creation time and every field but the title. The key is not the
 * entry's own: absence on that key does not reject a placement, and a removal of the entry itself
 * must not. A file or folder also records its path, so an older removal or move of that path can
 * be rejected. These keys exist so an older edit cannot change what the drop held.
 * Paths the entry had before a rename in this flush are `formerDescendantFloors`: those sit at
 * the rename's order, so the rename still replays and an older edit of the path it left does not.
 */
function removedGroupMemberKeys(before: readonly unknown[], op: Extract<BookmarkOp, { op: "drop" }>): string[] {
  return descendantMembers(before, op).flatMap((item) => memberKeysFor(item));
}

/** Entries inside the dropped group, nested groups included, as the list stood before the drop. */
function descendantMembers(before: readonly unknown[], op: Extract<BookmarkOp, { op: "drop" }>): Record<string, unknown>[] {
  const identity = itemFromSig(op.item.sig);
  if (!identity) return [];
  const members: Record<string, unknown>[] = [];
  const collect = (items: readonly unknown[]) => {
    for (const raw of items) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      members.push(item);
      if (Array.isArray(item.items)) collect(item.items);
    }
  };
  const walk = (items: readonly unknown[]) => {
    for (const raw of items) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      if (sameTitleIdentity(item, identity)) {
        if (Array.isArray(item.items)) collect(item.items);
        return;
      }
      if (Array.isArray(item.items)) walk(item.items);
    }
  };
  walk(before);
  return members;
}

/** Floor keys for one entry a drop took: the placement identity, and a file or folder's path. */
function memberKeysFor(item: Record<string, unknown>): string[] {
  const keys = memberFloorKeys(bookmarkSignature(item));
  if ((item.type === "file" || item.type === "folder") && typeof item.path === "string") {
    keys.push(memberPathKey(item.path));
    if (typeof item.subpath !== "string" || item.subpath === "") keys.push(memberPlainKey(item.path));
  }
  return keys;
}

/**
 * Paths a descendant had before it was renamed, walked back through each move, including a chain
 * and an entry inside a nested group. The walk is `lineageBack`: a gap, including an insert of
 * another bookmark on a path this one left, stops it. Each path is floored at that move's order.
 * An older title, removal or move of the former path is rejected. The move that left the path
 * shares the order, so it still replays when the batches rebuild the list the flush wrote;
 * flooring it at the drop would drop the rename and the group's holds would miss. A changed
 * snapshot drops that replay itself when the removal is in the file and the bookmark is not
 * (`movesConsumedByCoveredRemoval`).
 */
function formerDescendantFloors(
  steps: readonly ReplayStep[],
  dropAt: number,
  orderOf: (op: BookmarkOp) => BookmarkOrder | null,
): { keys: string[]; order: BookmarkOrder }[] {
  const current = steps[dropAt];
  if (!current || current.op.op !== "drop") return [];
  const floors: { keys: string[]; order: BookmarkOrder }[] = [];
  for (const member of descendantMembers(current.before, current.op)) {
    if ((member.type !== "file" && member.type !== "folder") || typeof member.path !== "string" || !member.path) continue;
    for (const carried of lineageBack(steps, dropAt, member, member.path)) {
      const order = orderOf(carried.op);
      if (!order || !carried.from) continue;
      const source = steps.find((candidate) => candidate.op === carried.op);
      const prior = source ? matchingAt(source.before, carried.from, member)[0] : undefined;
      if (!prior) continue;
      floors.push({ keys: memberKeysFor(prior), order });
    }
  }
  return floors;
}

/** The same file or folder before a move: type, creation time and heading, at `path`. */
function sameMovedMember(got: Record<string, unknown>, tracked: Record<string, unknown>, path: string): boolean {
  if (got.type !== tracked.type || got.path !== path) return false;
  if ((got.subpath ?? "") !== (tracked.subpath ?? "")) return false;
  if (got.ctime == null || tracked.ctime == null) return got.ctime == null && tracked.ctime == null;
  return got.ctime === tracked.ctime;
}

/** An entry a drop took with its group, as a placement of that entry looks it up. */
function memberFloorKeys(sig: string): string[] {
  return placementKeys(sig).map((key) => `member:${key}`);
}

/** Path of a file or folder a drop took. A move with no recorded chain rewrites every file on it. */
function memberPathKey(path: string): string {
  return `member-path:${path}`;
}

/**
 * The same path, scoped to the chain that carried the dropped bookmark.
 * A remembered move matches only when it carried that bookmark.
 */
function memberPathChainKey(chain: string, path: string): string {
  return `member-path-chain:${chain}:${path}`;
}

/** Path of a plain file or folder a drop took. A removal matches that path and no heading. */
function memberPlainKey(path: string): string {
  return `member-plain:${path}`;
}

/**
 * Keys of an entry a drop took, when `op` would rewrite that entry and so change what the group held.
 * An insert is not one of these: it changes the group by naming it, which `destinationRemovalKey` checks.
 * A move is not one of these either. A remembered move is checked on its chain
 * (`moveMemberPathSuperseded`). A move with no chain uses the path key there, because the op
 * renames every file on that path.
 */
function descendantMutationKeys(op: BookmarkOp): string[] {
  if (op.op === "title" || op.op === "drop" || op.op === "place") return memberFloorKeys(op.item.sig);
  if (op.op === "remove") return [memberPlainKey(op.path)];
  return [];
}

/**
 * Member-path floors for bookmarks a drop took, one chain each.
 * The chain is the earliest move `lineageBack` still includes and the bookmark it carried,
 * the same continuity as `carryLineage`. A gap stops the walk, so an insert of another
 * bookmark on a path this chain left is not appended, whether or not the creation times
 * agree. Two bookmarks one move carried do not share the floor. A remembered identity that
 * is not in that list does not get a floor. The path at the drop is floored at the drop.
 * Each path a rename left is floored at that rename, so the rename still replays. A move
 * of another chain that only shares the path, or only shares the move, does not match.
 */
function carriedMemberPathFloors(
  steps: readonly ReplayStep[],
  dropAt: number,
  orderOf: (op: BookmarkOp) => BookmarkOrder | null,
  chainKey: (root: BookmarkOp, member: Record<string, unknown>) => string,
): { keys: string[]; order: BookmarkOrder }[] {
  const current = steps[dropAt];
  if (!current || current.op.op !== "drop") return [];
  const dropOrder = orderOf(current.op);
  const floors: { keys: string[]; order: BookmarkOrder }[] = [];
  for (const member of descendantMembers(current.before, current.op)) {
    if ((member.type !== "file" && member.type !== "folder") || typeof member.path !== "string" || !member.path) continue;
    const carried = lineageBack(steps, dropAt, member, member.path);
    const root = carried[0]?.op;
    if (!root) continue;
    // The bookmark, not only the earliest move. Two bookmarks that move carried do not share this floor.
    // The title is the one the earliest move recorded, so a different title is not this chain.
    const chain = chainKey(root, member);
    for (const step of carried) {
      const at = orderOf(step.op);
      if (!at || !step.from) continue;
      floors.push({ keys: [memberPathChainKey(chain, step.from)], order: at });
    }
    if (dropOrder) floors.push({ keys: [memberPathChainKey(chain, member.path)], order: dropOrder });
  }
  return floors;
}

/** The dropped group and every group inside it in the list from before the drop. */
function descendantGroupKeys(before: readonly unknown[], op: Extract<BookmarkOp, { op: "drop" }>): string[] {
  const identity = itemFromSig(op.item.sig);
  if (!identity) return [];
  const keys: string[] = [];
  const nested = (items: readonly unknown[]) => {
    for (const raw of items) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      const key = groupRemovalKey(item);
      if (key) keys.push(key);
      if (Array.isArray(item.items)) nested(item.items);
    }
  };
  const walk = (items: readonly unknown[]) => {
    for (const raw of items) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      if (sameTitleIdentity(item, identity)) {
        const own = groupRemovalKey(item);
        if (own) keys.push(own);
        if (Array.isArray(item.items)) nested(item.items);
        return;
      }
      if (Array.isArray(item.items)) walk(item.items);
    }
  };
  walk(before);
  const own = groupRemovalKey(identity);
  if (own && !keys.includes(own)) keys.push(own);
  return keys;
}

/** Path identity shared by an add, a remove, and an insert. Two placements do not conflict on it: see `placementKeys`. */
const pathKey = (path: string, subpath?: unknown) => `path:${path}${typeof subpath === "string" && subpath ? subpath : ""}`;

/** A path, query or url more than one bookmark can share. A group key is already one group. */
function sharedBookmarkKey(key: string): boolean {
  return key.startsWith("path:") || key.startsWith("query:") || key.startsWith("url:");
}

function itemKeys(item: Record<string, unknown>): string[] {
  if (typeof item.path === "string") return [pathKey(item.path, item.subpath)];
  if (item.type === "group" && (typeof item.ctime === "number" || typeof item.ctime === "string")) return [`group:${String(item.ctime)}`];
  if (typeof item.query === "string") return [`query:${item.query}`];
  if (typeof item.url === "string") return [`url:${item.url}`];
  return [];
}

/** Who each move carried. An empty list renames every file on the path, which is how that move applies. */
type CarriedByMove = ReadonlyMap<BookmarkOp, readonly Record<string, unknown>[]>;

/**
 * A title a snapshot already joined, kept on the move after that edit leaves the batch.
 * `recorded` is the title the move stored for the bookmark. `ctime` is that bookmark's
 * creation time, omitted when it has none. Replay, arrival and the chain key use a pair
 * only for the bookmark those two name.
 */
type TitleLink = {
  source: string;
  result: string;
  recorded: string;
  type: string;
  subpath: string;
  ctime?: unknown;
};

/** Titles a contained edit already joined, kept on the move after that edit leaves the batch. */
type TitleLinkMap = ReadonlyMap<BookmarkOp, readonly TitleLink[]>;

function titleLinkOf(item: Record<string, unknown>, source: string, result: string): TitleLink {
  const link: TitleLink = {
    source,
    result,
    recorded: recordedTitle(item.title),
    type: typeof item.type === "string" ? item.type : "",
    subpath: typeof item.subpath === "string" ? item.subpath : "",
  };
  if (item.ctime != null) link.ctime = item.ctime;
  return link;
}

/** The bookmark `link` was learned from, without the path. The recorded title stays on it. */
function titleLinkOrigin(link: TitleLink): Record<string, unknown> {
  const origin: Record<string, unknown> = { type: link.type, title: link.recorded };
  if (link.subpath) origin.subpath = link.subpath;
  if (link.ctime != null) origin.ctime = link.ctime;
  return origin;
}

/** True when `link` was learned for `item`: same creation time, and the title the move recorded. */
function titleLinkMatches(link: TitleLink, item: Record<string, unknown>): boolean {
  const origin = titleLinkOrigin(link);
  return sameCreatedBookmark(origin, item) && recordedTitle(origin.title) === recordedTitle(item.title);
}

function sameTitleLink(a: TitleLink, b: TitleLink): boolean {
  return a.source === b.source && a.result === b.result && titleLinkMatches(a, titleLinkOrigin(b));
}

/**
 * True when `op` changed the bookmarks the window held and `snapshot` already contains that effect.
 * Identity overlap is not enough: a rename that could not apply to a bookmark missing from disk does
 * not contain the add it followed, so that add has to stay. An insert or an add that was renamed
 * afterwards is contained when that entry, followed through later moves that carried it, is what
 * the snapshot holds. `subsequent` is those later ops already shown to be in the snapshot, in
 * replay order. `carried` is who each later move took. A move with nothing recorded still renames
 * every file on its path.
 */
function bookmarkEffectContained(
  op: BookmarkOp,
  before: unknown[],
  after: unknown[],
  snapshot: unknown[],
  subsequent: readonly BookmarkOp[] = [],
  carried?: CarriedByMove,
  earlier: readonly BookmarkOp[] = [],
): boolean {
  if (stableJson(before) === stableJson(after)) return false;
  // A move is judged with every other move in the pass. One call here would
  // match its identities alone and let one entry retire two of them.
  if (op.op === "move") return false;
  if (op.op === "title") return titledEffectContained(op, snapshot, subsequent, carried);
  if (op.op === "remove") return !plainBookmarkPresent(snapshot, op.path);
  if (op.op === "add" || op.op === "insert") return introducedEffectContained(op, snapshot, subsequent, carried);
  if (op.op === "drop") return dropEffectContained(op, snapshot, earlier, carried);
  if (op.op === "place") return placedEffectContained(op, snapshot, subsequent, carried);
  return false;
}

/** JSON with object keys ordered, so a rebuilt list compares equal to the one it was built from. */
function stableJson(value: unknown): string {
  const order = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(order);
    if (!v || typeof v !== "object") return v;
    const source = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) out[key] = order(source[key]);
    return out;
  };
  return JSON.stringify(order(value));
}

function walkBookmarkItems(items: readonly unknown[], visit: (item: Record<string, unknown>) => void) {
  for (const raw of items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    visit(item);
    if (Array.isArray(item.items)) walkBookmarkItems(item.items, visit);
  }
}

/** A file or folder bookmark with this path and no subpath, as an add or a remove names it. */
function plainBookmarkPresent(items: readonly unknown[], path: string): boolean {
  let found = false;
  walkBookmarkItems(items, (item) => {
    if ((item.type === "file" || item.type === "folder") && item.path === path && !item.subpath) found = true;
  });
  return found;
}

function itemsWithPath(items: readonly unknown[], path: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  walkBookmarkItems(items, (item) => {
    if ((item.type === "file" || item.type === "folder") && item.path === path) found.push(item);
  });
  return found;
}

/** Bookmarks this move placed at `to`: they were not already there. */
function createdByMove(before: readonly unknown[], after: readonly unknown[], op: Extract<BookmarkOp, { op: "move" }>): Record<string, unknown>[] {
  const prior = new Set(itemsWithPath(before, op.to).map((item) => stableJson(item)));
  return itemsWithPath(after, op.to).filter((item) => !prior.has(stableJson(item)));
}

/**
 * Files the move did not carry that share a carried bookmark's creation time,
 * including one that was already at the destination. The title is kept, so a
 * later snapshot can tell that file from the chain. A carried bookmark is not
 * one of these, including under a title a pending edit already applied in the
 * reconstruction: that name is still the chain.
 */
function strangersIn(
  before: readonly unknown[],
  carried: readonly Record<string, unknown>[],
  titleOps: readonly Extract<BookmarkOp, { op: "title" }>[],
): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  walkBookmarkItems(before, (candidate) => {
    if (candidate.type !== "file" && candidate.type !== "folder") return;
    if (!carried.some((item) => sameCreatedBookmark(candidate, item))) return;
    // A pending title already renamed this carried bookmark in the reconstruction.
    // That name is the bookmark, not a sibling the move knew under another title.
    const title = recordedTitle(candidate.title);
    if (carried.some((item) => sameCreatedBookmark(candidate, item) && strangerTitles(item, titleOps).includes(title))) return;
    if (found.some((old) => sameCreatedBookmark(old, candidate) && recordedTitle(old.title) === title)) return;
    found.push({ ...candidate });
  });
  return found;
}

/** Strangers already recorded, plus any this reconstruction still shows. */
function retainedStrangers(
  prior: readonly Record<string, unknown>[] | undefined,
  seen: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  if (!prior?.length) return seen.map((item) => ({ ...item }));
  const kept = prior.map((item) => ({ ...item }));
  for (const candidate of seen) {
    if (kept.some((old) => sameCreatedBookmark(old, candidate) && recordedTitle(old.title) === recordedTitle(candidate.title))) continue;
    kept.push({ ...candidate });
  }
  return kept;
}

/**
 * Who a remembered move renames, after one reconstruction. Nothing remembered yet: whoever this
 * reconstruction placed at the new path, which is the list the move was first applied to.
 * Already remembered: those identities, as this reconstruction moved them when they were here.
 * A file this reconstruction also placed there, but the memory does not name, is not added.
 * An identity this list does not hold is kept, so the next replay does not rename every file
 * on the path. Two bookmarks that share a creation time, or that both have none, are not one
 * identity: the title tells them apart. A reconstruction that shows only one keeps the other.
 * One new title for that one bookmark is remembered as a pair and the recorded title stays,
 * so a later move still carries the name a stale file shows. Several new titles at once
 * replace the recorded set: the pairing of which title became which is not determined.
 */
function retainedMoveIdentities(
  prior: readonly Record<string, unknown>[] | undefined,
  created: readonly Record<string, unknown>[],
  links?: TitleLink[],
): Record<string, unknown>[] {
  if (!prior?.length) return created.map((item) => ({ ...item }));
  const classes = new Map<string, { prior: Record<string, unknown>[]; created: Record<string, unknown>[] }>();
  const bucket = (item: Record<string, unknown>) => {
    const key = carriedIdentityKey(item);
    let found = classes.get(key);
    if (!found) classes.set(key, found = { prior: [], created: [] });
    return found;
  };
  for (const item of prior) bucket(item).prior.push(item);
  for (const item of created) {
    const found = bucket(item);
    if (found.prior.length) found.created.push(item);
  }
  const kept: Record<string, unknown>[] = [];
  for (const group of classes.values()) {
    if (!group.created.length) {
      kept.push(...group.prior.map((item) => ({ ...item })));
      continue;
    }
    const priorTitles = group.prior.map((item) => recordedTitle(item.title));
    const renamed: Record<string, unknown>[] = [];
    for (const item of group.created) {
      const title = recordedTitle(item.title);
      const at = priorTitles.indexOf(title);
      if (at < 0) renamed.push(item);
      else {
        priorTitles.splice(at, 1);
        kept.push({ ...item });
      }
    }
    if (renamed.length === 1 && priorTitles.length === 1) {
      // The reconstruction showed one new title for the one bookmark of this
      // creation time. The recorded spelling stays, so a later move still carries
      // the stale name. A trim of that spelling is a different bookmark. The pair
      // is remembered by the caller.
      const createdItem = renamed[0];
      const oldTitle = priorTitles[0] ?? "";
      if (!createdItem) continue;
      const keptItem = { ...createdItem };
      if (oldTitle) keptItem.title = oldTitle;
      else delete keptItem.title;
      kept.push(keptItem);
      const observed = recordedTitle(createdItem.title);
      const priorItem = group.prior.find((old) => recordedTitle(old.title) === oldTitle);
      if (priorItem && observed !== oldTitle) links?.push(titleLinkOf(priorItem, oldTitle, observed));
      continue;
    }
    if (renamed.length && renamed.length === priorTitles.length) {
      kept.push(...renamed.map((item) => ({ ...item })));
      continue;
    }
    for (const title of priorTitles) {
      const item = group.prior.find((old) => recordedTitle(old.title) === title);
      if (item) kept.push({ ...item });
    }
  }
  return kept;
}

/**
 * Who an unrecorded move carried when the replay base did not show it.
 * A bookmark at `to` counts when an earlier move carried it to `from` and the
 * snapshot no longer holds it there. A file at any other path does not, even
 * when the creation time matches or both are missing. Nobody inherited leaves
 * the move unrecorded, so it still renames every file on the path.
 */
function inheritedMoveIdentities(
  steps: readonly ReplayStep[],
  identities: ReadonlyMap<BookmarkOp, readonly Record<string, unknown>[]>,
  snapshot: readonly unknown[],
): Map<BookmarkOp, readonly Record<string, unknown>[]> {
  const next = new Map(identities);
  for (const step of steps) {
    const move = step.op;
    if (move.op !== "move" || next.get(move)?.length) continue;
    const inherited: Record<string, unknown>[] = [];
    for (const arrived of itemsWithPath(snapshot, move.to)) {
      if (arrived.type !== "file" && arrived.type !== "folder") continue;
      const fromChain = [...next].some(([op, known]) => op.op === "move"
        && op !== move
        && op.to === move.from
        && known.some((item) => sameCreatedBookmark(item, arrived)));
      if (!fromChain) continue;
      if (itemsWithPath(snapshot, move.from).some((left) => sameMovedMember(left, arrived, move.from))) continue;
      inherited.push({ ...arrived });
    }
    if (inherited.length) next.set(move, inherited);
  }
  return next;
}

/**
 * The bookmark `moved` names, sitting at `path` in `items`.
 * Creation time and title both have to match. A sibling that only shares the
 * creation time, or shares having none, is not this bookmark still waiting.
 */
function sameIdentityAt(items: readonly unknown[], path: string, moved: Record<string, unknown>): boolean {
  const title = recordedTitle(moved.title);
  return itemsWithPath(items, path).some((candidate) => sameMovedMember(candidate, moved, path) && recordedTitle(candidate.title) === title);
}

type ReplayStep = { op: BookmarkOp; before: unknown[]; after: unknown[] };

/** Bookmarks matching `item` that sit at `path`. The path is the one this step put them on. */
function matchingAt(items: readonly unknown[], path: string, item: Record<string, unknown>): Record<string, unknown>[] {
  if (!path) return [];
  return itemsWithPath(items, path).filter((got) => sameMovedMember(got, item, path));
}

/**
 * One step along a bookmark's chain, or null when the walk stops.
 * `back` reads history: the bookmark must be on `path` after the step, and a
 * move onto `path` carries it only when it was not already there. `forward` is
 * the mirror. A gap, where this bookmark was not on the path, stops the walk,
 * so an earlier or later arrival is not picked up. A move that meets another
 * arrival of this identity stops it too: that is a different bookmark that
 * shares a creation time, or shares having none.
 */
function chainStep(
  step: ReplayStep,
  path: string,
  item: Record<string, unknown>,
  direction: "back" | "forward",
): { path: string; carried: boolean } | null {
  const incoming = direction === "back" ? step.after : step.before;
  const outgoing = direction === "back" ? step.before : step.after;
  if (!matchingAt(incoming, path, item).length) return null;
  const onto = direction === "back";
  if (step.op.op === "move" && (onto ? step.op.to === path : step.op.from === path)) {
    const stayed = matchingAt(outgoing, path, item).length;
    const other = onto ? step.op.from : step.op.to;
    const moved = matchingAt(outgoing, other, item).length;
    if (stayed > 0 && moved > 0) return null;
    if (stayed === 0 && moved > 0) return { path: other, carried: true };
  }
  if (!matchingAt(outgoing, path, item).length) return null;
  return { path, carried: false };
}

/**
 * Moves that brought `item` onto `start` before `origin`, earliest first.
 * Continuity is `chainStep` along `bookmarkChain`. A gap stops the walk when
 * the list holds this bookmark on a path of that chain. A file at any other
 * path is not that gap, even when the creation time matches or both are missing.
 * A move the chain did not take is not this bookmark, even when the list shows
 * it arriving on the path. When the list does not hold this bookmark, a move
 * the chain did take that meets the path is still this chain. A move with
 * nothing recorded does not jump that gap.
 */
function lineageBack(steps: readonly ReplayStep[], origin: number, item: Record<string, unknown>, start: string, carried?: CarriedByMove): CoveredStep[] {
  const back: CoveredStep[] = [];
  const chain = bookmarkChain(steps, item, start, carried);
  let path = start;
  for (let index = origin - 1; index >= 0 && path; index--) {
    chain.paths.add(path);
    const step = steps[index];
    const next = chainStep(step, path, item, "back");
    if (!next) {
      if (listHoldsBookmark(step, item, chain.paths)) break;
      const bridged = rememberedBridge(step, path, chain, "back");
      if (bridged) {
        back.push(bridged);
        path = bridged.from;
        if (path) chain.paths.add(path);
      }
      continue;
    }
    if (next.carried && step.op.op === "move" && !acceptsCarry(step.op, chain, carried)) continue;
    if (next.carried && step.op.op === "move") back.push({ op: step.op, from: step.op.from, to: step.op.to });
    path = next.path;
  }
  back.reverse();
  return back;
}

/**
 * The moves that carried `item` through the rename at `origin`, earliest first.
 * The walk follows each step's list along `bookmarkChain`. A move joins only when
 * this chain took it. A file with the same creation time, or with none, that reached
 * the path by its own move does not. A gap, where this bookmark was not on the path,
 * stops the walk when the list holds it on a path of this chain, so an earlier arrival
 * is not picked up later. A file anywhere else is not that gap, even when the creation
 * time matches or both are missing. A list that never held the bookmark is not a gap
 * either: a later or earlier move this chain took, that leaves or arrives on this path,
 * stays in the chain.
 */
function carryLineage(steps: readonly ReplayStep[], origin: number, item: Record<string, unknown>, carried?: CarriedByMove): CoveredStep[] {
  const move = steps[origin]?.op;
  if (!move || move.op !== "move") return [];
  const back = lineageBack(steps, origin, item, move.from, carried);
  const forward: CoveredStep[] = [{ op: move, from: move.from, to: move.to }];
  const chain = bookmarkChain(steps, item, move.to, carried);
  if (move.from) chain.paths.add(move.from);
  let path = move.to;
  for (let index = origin + 1; index < steps.length && path; index++) {
    chain.paths.add(path);
    const step = steps[index];
    const next = chainStep(step, path, item, "forward");
    if (!next) {
      if (listHoldsBookmark(step, item, chain.paths)) break;
      const bridged = rememberedBridge(step, path, chain, "forward");
      if (bridged) {
        forward.push(bridged);
        path = bridged.to;
        if (path) chain.paths.add(path);
      }
      continue;
    }
    if (next.carried && step.op.op === "move" && !acceptsCarry(step.op, chain, carried)) continue;
    if (next.carried && step.op.op === "move") forward.push({ op: step.op, from: step.op.from, to: step.op.to });
    path = next.path;
  }
  return [...back, ...forward];
}

type MoveOp = Extract<BookmarkOp, { op: "move" }>;

/** The recorded moves of one carried bookmark, and the paths those moves name. */
type BookmarkChain = { paths: Set<string>; moves: Set<MoveOp> };

function moveRemembers(known: readonly Record<string, unknown>[] | undefined, item: Record<string, unknown>): boolean {
  return !!known?.some((made) => sameCreatedBookmark(made, item));
}

/**
 * `move` arrives at `path` from outside the chain, and an earlier move of this
 * bookmark already arrives there from a path on the chain. The later move is a
 * different bookmark that reached the same path. A move that left this chain and
 * came back is the earlier one, so it stays. Creation time is not enough: both
 * bookmarks can share one, or both can have none.
 */
function foreignArrival(
  move: MoveOp,
  path: string,
  paths: ReadonlySet<string>,
  item: Record<string, unknown>,
  carried: CarriedByMove | undefined,
  steps: readonly ReplayStep[],
): boolean {
  if (!carried || move.to !== path || !move.from || paths.has(move.from)) return false;
  const at = steps.findIndex((step) => step.op === move);
  for (let index = 0; index < steps.length; index++) {
    if (at >= 0 && index >= at) break;
    const other = steps[index].op;
    if (other.op !== "move" || other === move || other.to !== path || !other.from || !paths.has(other.from)) continue;
    if (moveRemembers(carried.get(other), item)) return true;
  }
  return false;
}

/**
 * The chain of `item` reachable from `walkPath`.
 * The walk path and the path stored on the bookmark are the root. A remembered
 * move joins when one of its ends is already on the chain. A later move that
 * arrives from outside, while an earlier move of this bookmark already arrives
 * from a chain path, does not: that is a different bookmark on a shared path.
 * A move that only matches the creation time, or matches by both having none,
 * and shares no end with this chain, stays out. A step that shows the bookmark
 * on the far end of a move pulls that end in once the near end is included,
 * unless that arrival is the other bookmark. A path no connected move names
 * stays out, so a file there cannot stand in for one on the chain.
 */
function bookmarkChain(
  steps: readonly ReplayStep[],
  item: Record<string, unknown>,
  walkPath: string,
  carried?: CarriedByMove,
): BookmarkChain {
  const paths = new Set<string>();
  const moves = new Set<MoveOp>();
  if (walkPath) paths.add(walkPath);
  if (typeof item.path === "string" && item.path) paths.add(item.path);
  let grew = true;
  while (grew) {
    grew = false;
    for (const step of steps) {
      const op = step.op;
      if (op.op !== "move" || moves.has(op)) continue;
      const fromIn = !!op.from && paths.has(op.from);
      const toIn = !!op.to && paths.has(op.to);
      if (!fromIn && !toIn) continue;
      const known = carried?.get(op);
      if (moveRemembers(known, item)) {
        if (!fromIn && toIn && op.to && foreignArrival(op, op.to, paths, item, carried, steps)) continue;
        moves.add(op);
        if (op.from && !paths.has(op.from)) {
          paths.add(op.from);
          grew = true;
        }
        if (op.to && !paths.has(op.to)) {
          paths.add(op.to);
          grew = true;
        }
        continue;
      }
      const shown = (at: string) => at.length > 0 && (matchingAt(step.before, at, item).length > 0 || matchingAt(step.after, at, item).length > 0);
      if (fromIn && op.to && !paths.has(op.to) && shown(op.to)) {
        paths.add(op.to);
        grew = true;
      }
      if (toIn && op.from && !paths.has(op.from) && shown(op.from) && (!op.to || !foreignArrival(op, op.to, paths, item, carried, steps))) {
        paths.add(op.from);
        grew = true;
      }
    }
  }
  return { paths, moves };
}

/**
 * The list shows `move` carrying `item`, and that move belongs to this chain.
 * A remembered move the chain did not take is a different bookmark, even when
 * the creation time matches or both are missing. Nothing recorded still renames
 * every file on the path, so the list is what says whether this bookmark moved.
 */
function acceptsCarry(move: MoveOp, chain: BookmarkChain, carried: CarriedByMove | undefined): boolean {
  if (chain.moves.has(move)) return true;
  const known = carried?.get(move);
  return !known?.length;
}

/**
 * The replay list holds this bookmark on a path of its chain.
 * Type, heading and creation time still have to match, and the path has to be
 * one `bookmarkChain` reached from the walk. A match at any other path is a
 * different bookmark, including when both creation times are missing. An empty
 * path does not count. A missing bookmark is not a gap by itself.
 */
function listHoldsBookmark(step: ReplayStep, item: Record<string, unknown>, paths: ReadonlySet<string>): boolean {
  let found = false;
  const visit = (items: readonly unknown[]) => {
    walkBookmarkItems(items, (got) => {
      const path = typeof got.path === "string" ? got.path : "";
      if (!path || !paths.has(path)) return;
      if (sameCreatedBookmark(got, item)) found = true;
    });
  };
  visit(step.before);
  visit(step.after);
  return found;
}

/**
 * A move the list does not show, that this chain still carried onto or off `path`.
 * The move has to be one `bookmarkChain` reached from the walk. A move that only
 * matches the creation time, or matches by both having none, does not jump the
 * gap. Nothing recorded does not either: that move is path-wide, and the list
 * is what says whether this bookmark was on it.
 */
function rememberedBridge(
  step: ReplayStep,
  path: string,
  chain: BookmarkChain,
  direction: "back" | "forward",
): CoveredStep | null {
  if (step.op.op !== "move" || !chain.moves.has(step.op)) return null;
  if ((direction === "forward" ? step.op.from : step.op.to) !== path) return null;
  return { op: step.op, from: step.op.from, to: step.op.to };
}

/** Paths the recorded chain named, including the path stored on `item`. */
function lineagePaths(lineage: readonly CoveredStep[], item: Record<string, unknown>): Set<string> {
  const paths = new Set<string>();
  if (typeof item.path === "string" && item.path) paths.add(item.path);
  for (const step of lineage) {
    if (step.from) paths.add(step.from);
    if (step.to) paths.add(step.to);
  }
  return paths;
}

/**
 * Paths that count as this bookmark coming back. Records that share a move are one chain,
 * so a later step's record still includes the path the earliest rename left.
 */
function chainPaths(drop: CoveredRemoval, member: CoveredIdentity): Set<string> {
  const paths = new Set<string>();
  for (const other of drop.taken) {
    const related = sameCreatedBookmark(other.item, member.item)
      && other.lineage.some((step) => member.lineage.some((own) => own.op === step.op));
    if (!related && other !== member) continue;
    for (const path of lineagePaths(other.lineage, other.item)) paths.add(path);
  }
  if (!paths.size) {
    for (const path of lineagePaths(member.lineage, member.item)) paths.add(path);
  }
  return paths;
}

/**
 * `item` sits on one of `paths`. Type, creation time, heading and title have to match.
 * A sibling that only shares the creation time, or shares having none, is not this bookmark
 * come back, even on a path this chain recorded.
 */
function bookmarkOnPaths(items: readonly unknown[], item: Record<string, unknown>, paths: ReadonlySet<string>): boolean {
  const title = recordedTitle(item.title);
  let found = false;
  walkBookmarkItems(items, (got) => {
    const path = typeof got.path === "string" ? got.path : "";
    if (!paths.has(path)) return;
    if (!sameMovedMember(got, item, path) || recordedTitle(got.title) !== title) return;
    found = true;
  });
  return found;
}

/** The recorded chain for this move and bookmark, when a covered drop has one. */
function recordedLineage(prior: readonly CoveredRemoval[] | undefined, move: BookmarkOp, item: Record<string, unknown>): readonly CoveredStep[] | null {
  if (!prior) return null;
  for (const drop of prior) {
    for (const member of drop.taken) {
      if (!sameCreatedBookmark(member.item, item)) continue;
      if (member.lineage.some((step) => step.op === move)) return member.lineage;
    }
  }
  return null;
}

/** True when `item` is back on a path the covered chain recorded for `move`. */
function returnedOnRecord(prior: readonly CoveredRemoval[] | undefined, move: BookmarkOp, item: Record<string, unknown>, snapshot: readonly unknown[]): boolean {
  if (!prior) return false;
  for (const drop of prior) {
    for (const member of drop.taken) {
      if (!sameCreatedBookmark(member.item, item)) continue;
      if (!member.lineage.some((step) => step.op === move)) continue;
      if (bookmarkOnPaths(snapshot, item, chainPaths(drop, member))) return true;
    }
  }
  return false;
}

/**
 * The title a title edit stores. The edit trims, so a missing title and a blank
 * one are the same. This is the applied result, not the spelling a move recorded.
 */
function shownTitle(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The spelling a move or a snapshot recorded. A trim of it is a different
 * bookmark. A missing title and an empty one are the same; a title of spaces is not.
 */
function recordedTitle(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Paths this move and the later moves that carry `item` name.
 * A title edited on one of those paths is this bookmark's title, including when
 * the path is not the one stored on the remembered item.
 */
function chainPathsAfter(
  item: Record<string, unknown>,
  move: Extract<BookmarkOp, { op: "move" }>,
  steps: readonly { op: BookmarkOp }[],
  index: number,
  until: number,
  carried: CarriedByMove | undefined,
): Set<string> {
  const paths = new Set<string>([move.from, move.to]);
  if (typeof item.path === "string" && item.path) paths.add(item.path);
  let cursor = move.to;
  for (let later = index + 1; later < until; later++) {
    const next = steps[later]?.op;
    if (!next || next.op !== "move" || next.from !== cursor || !carriesRecordedTitle(next, item, carried)) continue;
    paths.add(next.from);
    paths.add(next.to);
    cursor = next.to;
  }
  return paths;
}

/**
 * Titles this identity can show, preferred name first.
 * `start` is that name. Each edge joins a title the chain recorded to the
 * title an edit wrote, and the walk follows either way, so a stale file and
 * a file that already has the new name are the same bookmark.
 */
function titlesFrom(start: string, edges: readonly (readonly [string, string])[]): string[] {
  const seen = new Set<string>([start]);
  let frontier = [start];
  while (frontier.length) {
    const next: string[] = [];
    for (const title of frontier) {
      for (const [source, result] of edges) {
        const other = source === title ? result : result === title ? source : "";
        if (!other || seen.has(other)) continue;
        seen.add(other);
        next.push(other);
      }
    }
    frontier = next;
  }
  return [...seen];
}

/**
 * Title the chain recorded for `item`, then each later title the snapshot contains.
 * The move stored the title that kept this bookmark apart from one already at the
 * destination. A title op names that recorded title, so a different bookmark that
 * only shares a creation time, or shares having none, is not retitled here.
 * The last title is the one the contained edits leave behind.
 */
function titlesAfterMoves(item: Record<string, unknown>, subsequent: readonly BookmarkOp[], carried?: CarriedByMove): string[] {
  const titles: string[] = [];
  let title = recordedTitle(item.title);
  let path = typeof item.path === "string" ? item.path : "";
  const origin = path;
  titles.push(title);
  for (const op of subsequent) {
    if (op.op === "move") {
      if (path && op.from === path && carriesRecordedTitle(op, item, carried)) path = op.to;
      continue;
    }
    if (op.op !== "title") continue;
    const ident = itemFromSig(op.item.sig);
    if (!ident || !sameCreatedBookmark(ident, item)) continue;
    const named = typeof ident.path === "string" ? ident.path : "";
    if (named && named !== path && named !== origin) continue;
    if (recordedTitle(ident.title) !== title) continue;
    title = shownTitle(op.title);
    if (!titles.includes(title)) titles.push(title);
  }
  return titles;
}

/** Names replay accepts for `item`: the recorded title, a pending edit, or a title already remembered for this bookmark. */
function replayTitleChain(
  item: Record<string, unknown>,
  pending: readonly Extract<BookmarkOp, { op: "title" }>[] | undefined,
  links: readonly TitleLink[] | undefined,
): string[] {
  const edges: [string, string][] = [];
  for (const link of links ?? []) {
    if (!titleLinkMatches(link, item)) continue;
    edges.push([link.source, link.result]);
  }
  for (const op of pending ?? []) {
    const named = itemFromSig(op.item.sig);
    if (!named || !sameCreatedBookmark(named, item)) continue;
    edges.push([recordedTitle(named.title), shownTitle(op.title)]);
  }
  return titlesFrom(recordedTitle(item.title), edges);
}

/**
 * Names arrival accepts for `item`. The preferred name is the one later contained
 * titles leave behind. Earlier names in that chain, and titles remembered from a
 * landed edit, still belong to this bookmark and not to one that only shares a
 * creation time.
 */
function arrivalTitleChain(
  item: Record<string, unknown>,
  subsequent: readonly BookmarkOp[],
  carried: CarriedByMove | undefined,
  links: readonly TitleLink[] | undefined,
): string[] {
  const forward = titlesAfterMoves(item, subsequent, carried);
  const preferred = forward[forward.length - 1] ?? recordedTitle(item.title);
  const edges: [string, string][] = [];
  for (let index = 1; index < forward.length; index++) edges.push([forward[index - 1] ?? "", forward[index] ?? ""]);
  for (const link of links ?? []) {
    if (!titleLinkMatches(link, item)) continue;
    edges.push([link.source, link.result]);
  }
  return titlesFrom(preferred, edges);
}

/** Type, heading and creation time. Two missing creation times share a class. A number does not match a missing one. */
function createdClassKey(item: Record<string, unknown>): string {
  const ctime = item.ctime == null ? "" : `${typeof item.ctime}:${String(item.ctime)}`;
  return `${String(item.type)}|${item.subpath ?? ""}|${ctime}`;
}

/**
 * Minimum-cost perfect matching, used as maximum weight.
 * A real edge of weight 2 costs 0 and a real edge of weight 1 costs 1.
 * Anything else costs more than every real edge together, and those pairs are dropped,
 * so the result is the heaviest set of real edges that uses each side once.
 */
function maximumWeightAssignment(weights: readonly (readonly number[])[]): Map<number, number> {
  const rows = weights.length;
  const cols = weights[0]?.length ?? 0;
  const assigned = new Map<number, number>();
  if (!rows || !cols) return assigned;
  const n = Math.max(rows, cols);
  const big = 1_000_000;
  const cost: number[][] = [];
  for (let row = 0; row < n; row++) {
    const line: number[] = [];
    for (let col = 0; col < n; col++) {
      const weight = row < rows && col < cols ? weights[row][col] : 0;
      line.push(weight > 0 ? 2 - weight : big);
    }
    cost.push(line);
  }
  const left = new Array<number>(n + 1).fill(0);
  const right = new Array<number>(n + 1).fill(0);
  const pair = new Array<number>(n + 1).fill(0);
  const way = new Array<number>(n + 1).fill(0);
  const infinity = 1e15;
  for (let row = 1; row <= n; row++) {
    pair[0] = row;
    let column = 0;
    const minValue = new Array<number>(n + 1).fill(infinity);
    const used = new Array<boolean>(n + 1).fill(false);
    let guard = 0;
    do {
      if (++guard > n * n + 5) return assigned;
      used[column] = true;
      const matchedRow = pair[column];
      let delta = infinity;
      let next = 0;
      for (let candidate = 1; candidate <= n; candidate++) {
        if (used[candidate]) continue;
        const current = cost[matchedRow - 1][candidate - 1] - left[matchedRow] - right[candidate];
        if (current < minValue[candidate]) {
          minValue[candidate] = current;
          way[candidate] = column;
        }
        if (minValue[candidate] < delta) {
          delta = minValue[candidate];
          next = candidate;
        }
      }
      for (let candidate = 0; candidate <= n; candidate++) {
        if (used[candidate]) {
          left[pair[candidate]] += delta;
          right[candidate] -= delta;
        } else minValue[candidate] -= delta;
      }
      column = next;
    } while (pair[column] !== 0);
    do {
      const previous = way[column];
      pair[column] = pair[previous];
      column = previous;
    } while (column !== 0);
  }
  for (let column = 1; column <= n; column++) {
    const row = pair[column];
    if (row >= 1 && row <= rows && column <= cols && weights[row - 1][column - 1] > 0) assigned.set(row - 1, column - 1);
  }
  return assigned;
}

/** Weight 2 when the entry shows the preferred title, 1 for another title in the chain, 0 otherwise. */
function strictTitleWeight(identity: Record<string, unknown>, titles: readonly string[], entry: Record<string, unknown>): number {
  if (!sameCreatedBookmark(identity, entry)) return 0;
  const at = titles.indexOf(recordedTitle(entry.title));
  if (at < 0) return 0;
  return at === 0 ? 2 : 1;
}

/**
 * Pair snapshot entries with the identities a move recorded, one to one.
 *
 * An entry matches an identity only when the creation time is that identity's
 * and the title is that identity's preferred title or another title in its chain.
 * Each entry is used once. Each identity is used once.
 *
 * After those pairs, a retitle is allowed only when one identity and one entry
 * of that creation time are still unmatched. That entry takes that identity.
 * Two identities left over do not share the one entry, and two entries do not
 * guess which title moved. A file the move already recorded under a different
 * title is not an entry: `strangers` drops it before the match. An identity
 * that already shows one of its titles on another path is not still waiting
 * to claim the unmatched entry: `blockers` are those other paths.
 */
function matchIdentitiesOneToOne(
  identities: readonly { item: Record<string, unknown>; titles: readonly string[] }[],
  entries: readonly Record<string, unknown>[],
  strangers?: readonly Record<string, unknown>[],
  /**
   * Files on other paths. An identity already showing one of its own titles
   * there is not competing for the unmatched entry, and is not marked arrived.
   * A sibling that only shares the creation time does not settle it.
   */
  blockers?: readonly Record<string, unknown>[],
): Map<Record<string, unknown>, Record<string, unknown>> {
  const matched = new Map<Record<string, unknown>, Record<string, unknown>>();
  const pool = entries.filter((entry) => {
    if (!isRecordedStranger(entry, strangers)) return true;
    // The chain learned this title after the stranger was recorded. The entry is
    // the bookmark, and a sibling's old name must not hide it.
    return identities.some((identity) => strictTitleWeight(identity.item, identity.titles, entry) > 0);
  });
  if (!identities.length || !pool.length) return matched;
  const weights = identities.map((identity) => pool.map((entry) => strictTitleWeight(identity.item, identity.titles, entry)));
  const chosen = maximumWeightAssignment(weights);
  const used = new Set<Record<string, unknown>>();
  for (const [row, col] of chosen) {
    const identity = identities[row]?.item;
    const entry = pool[col];
    if (!identity || !entry) continue;
    matched.set(identity, entry);
    used.add(entry);
  }
  const classes = new Map<string, { ids: Record<string, unknown>[]; entries: Record<string, unknown>[] }>();
  const group = (key: string) => {
    let found = classes.get(key);
    if (!found) classes.set(key, found = { ids: [], entries: [] });
    return found;
  };
  for (const identity of identities) group(createdClassKey(identity.item)).ids.push(identity.item);
  for (const entry of pool) group(createdClassKey(entry)).entries.push(entry);
  const titlesOf = new Map(identities.map((row) => [row.item, row.titles]));
  // An identity already showing one of its own titles on another path is not
  // competing for the unmatched entry here. A sibling that only shares the
  // creation time does not settle it, and does not become its retitle.
  const settled = (item: Record<string, unknown>) => (blockers ?? []).some((entry) =>
    !isRecordedStranger(entry, strangers) && strictTitleWeight(item, titlesOf.get(item) ?? [], entry) > 0);
  for (const klass of classes.values()) {
    const openIds = klass.ids.filter((item) => !matched.has(item) && !settled(item));
    const openEntries = klass.entries.filter((entry) => !used.has(entry));
    if (openIds.length !== 1 || openEntries.length !== 1) continue;
    const identity = openIds[0];
    if (!identity) continue;
    const entry = openEntries[0];
    if (!entry) continue;
    matched.set(identity, entry);
    used.add(entry);
  }
  return matched;
}

/**
 * A file the move already knew was not the one it carried.
 * The title is the one that file had. A destination resident is included,
 * and so is a file that was on another path. A retitle of the chain's own
 * bookmark does not match: that title was not one of these.
 */
function isRecordedStranger(candidate: Record<string, unknown>, strangers: readonly Record<string, unknown>[] | undefined): boolean {
  if (!strangers?.length) return false;
  const title = recordedTitle(candidate.title);
  return strangers.some((known) => sameCreatedBookmark(known, candidate) && recordedTitle(known.title) === title);
}

/**
 * Titles a pending edit gives a stranger, in either direction.
 * The reconstruction already shows the new name. A stale snapshot still shows
 * the old one. Both are the file the move knew, not the bookmark it carried.
 * The walk starts from the recorded title, so a sibling that only shares the
 * creation time does not lend its names.
 */
function strangerTitles(stranger: Record<string, unknown>, titleOps: readonly Extract<BookmarkOp, { op: "title" }>[]): string[] {
  const titles = new Set<string>([recordedTitle(stranger.title)]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const op of titleOps) {
      const named = itemFromSig(op.item.sig);
      if (!named || !sameCreatedBookmark(named, stranger)) continue;
      const from = recordedTitle(named.title);
      const to = shownTitle(op.title);
      if (titles.has(from) && !titles.has(to)) {
        titles.add(to);
        grew = true;
      } else if (titles.has(to) && !titles.has(from)) {
        titles.add(from);
        grew = true;
      }
    }
  }
  return [...titles];
}

function expandStrangerTitles(
  strangers: readonly Record<string, unknown>[],
  titleOps: readonly Extract<BookmarkOp, { op: "title" }>[],
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const stranger of strangers) {
    for (const title of strangerTitles(stranger, titleOps)) {
      if (out.some((old) => sameCreatedBookmark(old, stranger) && recordedTitle(old.title) === title)) continue;
      out.push(title === recordedTitle(stranger.title) ? stranger : { ...stranger, title });
    }
  }
  return out;
}

/**
 * Strangers recorded for this move and for later moves the follow already resolved.
 * A file known there is not evidence that this chain arrived. The caller drops a
 * record that is this move's own identity: a sibling's move stored it because
 * the creation time matched and the title did not.
 */
function strangersAlong(
  op: BookmarkOp,
  subsequent: readonly BookmarkOp[],
  strangers: CarriedByMove | undefined,
): readonly Record<string, unknown>[] {
  if (!strangers) return [];
  const out: Record<string, unknown>[] = [];
  const take = (move: BookmarkOp) => {
    const known = strangers.get(move);
    if (known?.length) out.push(...known);
  };
  take(op);
  for (const later of subsequent) if (later.op === "move") take(later);
  return out;
}

/** One identity in the pass-wide arrival match, followed to the path its own later moves leave it on. */
type ArrivalClaim = {
  op: BookmarkOp;
  item: Record<string, unknown>;
  titles: readonly string[];
  strangers: readonly Record<string, unknown>[];
};

function identitiesOfStep(
  step: ReplayStep,
  moveIdentities: ReadonlyMap<BookmarkOp, readonly Record<string, unknown>[]> | undefined,
): readonly Record<string, unknown>[] {
  if (step.op.op !== "move") return [];
  const known = moveIdentities?.get(step.op);
  if (known) return known;
  return createdByMove(step.before, step.after, step.op);
}

/**
 * The two claims are steps of one recorded chain.
 * The earlier move's lineage includes the later one, or the chain walked from
 * the path that earlier move left already includes it. A move that only
 * converges on the destination does not. Callers have already required the
 * same spelling: a co-passenger whose title only trims to the same word does
 * not join.
 */
function arrivalClaimsShareChain(
  left: ArrivalClaim,
  right: ArrivalClaim,
  steps: readonly ReplayStep[],
  carried: CarriedByMove | undefined,
): boolean {
  if (left.op.op !== "move" || right.op.op !== "move") return false;
  const leftAt = steps.findIndex((step) => step.op === left.op);
  const rightAt = steps.findIndex((step) => step.op === right.op);
  if (leftAt < 0 || rightAt < 0 || leftAt === rightAt) return false;
  const earlier = leftAt < rightAt ? leftAt : rightAt;
  const later = leftAt < rightAt ? rightAt : leftAt;
  const earlierClaim = leftAt < rightAt ? left : right;
  const laterOp = steps[later]?.op;
  if (!laterOp || laterOp.op !== "move") return false;
  if (carryLineage(steps, earlier, earlierClaim.item, carried).some((step) => step.op === laterOp)) return true;
  const from = steps[earlier]?.op.op === "move" ? steps[earlier].op.from : "";
  const chain = bookmarkChain(steps, earlierClaim.item, from, carried);
  return chain.moves.has(laterOp);
}

/**
 * Claims that are one bookmark across moves share a row.
 * The recorded spelling and the creation time are that bookmark, and the moves
 * have to be one chain. Two steps of that chain then take one entry. Two
 * bookmarks stay two rows, including when their titles match after trimming
 * and including when a later title of one is the same word as a title of the
 * other. The same spelling on two moves that do not continue each other stays
 * two rows as well. Claims of one move stay separate: that move already
 * recorded them apart.
 */
function clusterArrivalClaims(
  claims: readonly ArrivalClaim[],
  steps: readonly ReplayStep[],
  carried: CarriedByMove | undefined,
): ArrivalClaim[][] {
  const parent = claims.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    for (;;) {
      const next = parent[root];
      if (next === undefined || next === root) break;
      root = next;
    }
    let cursor = index;
    while (cursor !== root) {
      const next = parent[cursor];
      parent[cursor] = root;
      if (next === undefined || next === cursor) break;
      cursor = next;
    }
    return root;
  };
  for (let left = 0; left < claims.length; left++) {
    for (let right = left + 1; right < claims.length; right++) {
      const a = claims[left];
      const b = claims[right];
      if (!a || !b || a.op === b.op) continue;
      if (!sameCreatedBookmark(a.item, b.item)) continue;
      if (recordedTitle(a.item.title) !== recordedTitle(b.item.title)) continue;
      if (!arrivalClaimsShareChain(a, b, steps, carried)) continue;
      parent[find(left)] = find(right);
    }
  }
  const groups = new Map<number, ArrivalClaim[]>();
  for (let index = 0; index < claims.length; index++) {
    const claim = claims[index];
    if (!claim) continue;
    const root = find(index);
    const list = groups.get(root);
    if (list) list.push(claim);
    else groups.set(root, [claim]);
  }
  return [...groups.values()];
}

function rowStrictWeight(row: readonly ArrivalClaim[], entry: Record<string, unknown>): number {
  let best = 0;
  for (const claim of row) {
    const weight = strictTitleWeight(claim.item, claim.titles, entry);
    if (weight > best) best = weight;
  }
  return best;
}

/** The bookmark already shows one of its own titles on another path, so it is not waiting for a retitle here. */
function rowSettled(row: readonly ArrivalClaim[], blockers: readonly Record<string, unknown>[]): boolean {
  return blockers.some((entry) => row.some((claim) =>
    !isRecordedStranger(entry, claim.strangers) && strictTitleWeight(claim.item, claim.titles, entry) > 0));
}

/**
 * A leftover entry can stand for this row when it is the same creation time and
 * it is not a file the move already recorded under another title. A title the
 * chain has since learned stays eligible: that is the bookmark, not the stranger.
 */
function rowCanTake(row: readonly ArrivalClaim[], entry: Record<string, unknown>): boolean {
  const item = row[0]?.item;
  if (!item || !sameCreatedBookmark(item, entry)) return false;
  if (row.some((claim) => strictTitleWeight(claim.item, claim.titles, entry) > 0)) return true;
  return !row.some((claim) => isRecordedStranger(entry, claim.strangers));
}

/**
 * One assignment for every claim that followed to this path.
 * Rows are one bookmark each. An entry is used once. After the title matches,
 * a retitle is allowed only when one row and one entry of that creation time
 * are still open. Two bookmarks left over do not share the one entry.
 */
function matchClaimsOneToOne(
  claims: readonly ArrivalClaim[],
  entries: readonly Record<string, unknown>[],
  blockers: readonly Record<string, unknown>[],
  steps: readonly ReplayStep[],
  carried: CarriedByMove | undefined,
): ArrivalClaim[] {
  const rows = clusterArrivalClaims(claims, steps, carried);
  const arrived: ArrivalClaim[] = [];
  if (!rows.length || !entries.length) return arrived;
  const weights = rows.map((row) => entries.map((entry) => rowStrictWeight(row, entry)));
  const chosen = maximumWeightAssignment(weights);
  const used = new Set<Record<string, unknown>>();
  const matched = new Set<ArrivalClaim[]>();
  for (const [rowIndex, col] of chosen) {
    const row = rows[rowIndex];
    const entry = entries[col];
    if (!row || !entry) continue;
    matched.add(row);
    used.add(entry);
    arrived.push(...row);
  }
  const classes = new Map<string, { rows: ArrivalClaim[][]; entries: Record<string, unknown>[] }>();
  const group = (key: string) => {
    let found = classes.get(key);
    if (!found) classes.set(key, found = { rows: [], entries: [] });
    return found;
  };
  for (const row of rows) {
    const item = row[0]?.item;
    if (item) group(createdClassKey(item)).rows.push(row);
  }
  for (const entry of entries) group(createdClassKey(entry)).entries.push(entry);
  for (const klass of classes.values()) {
    const openRows = klass.rows.filter((row) => !matched.has(row) && !rowSettled(row, blockers));
    if (openRows.length !== 1) continue;
    const row = openRows[0];
    if (!row) continue;
    const openEntries = klass.entries.filter((entry) => !used.has(entry) && rowCanTake(row, entry));
    if (openEntries.length !== 1) continue;
    const entry = openEntries[0];
    if (!entry) continue;
    matched.add(row);
    used.add(entry);
    arrived.push(...row);
  }
  return arrived;
}

/**
 * One matching for every identity of every move in this pass.
 * Identities that follow to one path are matched together, so an entry there
 * is used once across moves. Two steps of one bookmark share that entry.
 * Two bookmarks that only converge on the path do not. An identity the snapshot
 * omits stays unmatched, and the single retitle cannot stand in for both.
 */
function arrivedAcrossMoves(
  steps: readonly ReplayStep[],
  snapshot: readonly unknown[],
  contained: ReadonlySet<BookmarkOp>,
  consumed: ReadonlySet<BookmarkOp> | undefined,
  moveIdentities: ReadonlyMap<BookmarkOp, readonly Record<string, unknown>[]> | undefined,
  strangers: CarriedByMove | undefined,
  links: TitleLinkMap | undefined,
): Map<BookmarkOp, Set<Record<string, unknown>>> {
  const byPath = new Map<string, ArrivalClaim[]>();
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    if (!step || step.op.op !== "move") continue;
    const known = identitiesOfStep(step, moveIdentities);
    if (!known.length) continue;
    const subsequent = laterContainedOps(steps, index, contained, consumed);
    // A later move of a sibling records this identity as a stranger: same creation
    // time, other title. That record must not hide this identity's own entry.
    const own = strangersAlong(step.op, subsequent, strangers).filter((candidate) =>
      !known.some((item) => sameCreatedBookmark(item, candidate) && recordedTitle(item.title) === recordedTitle(candidate.title)));
    const remembered = links?.get(step.op);
    for (const item of known) {
      const followed = followTreePath(item, subsequent, moveIdentities);
      const path = typeof followed.path === "string" ? followed.path : "";
      if (!path) continue;
      const claim: ArrivalClaim = {
        op: step.op,
        item,
        titles: arrivalTitleChain(item, subsequent, moveIdentities, remembered),
        strangers: own,
      };
      const list = byPath.get(path);
      if (list) list.push(claim);
      else byPath.set(path, [claim]);
    }
  }
  const arrived = new Map<BookmarkOp, Set<Record<string, unknown>>>();
  for (const [path, claims] of byPath) {
    const here = itemsWithPath(snapshot, path);
    const elsewhere: Record<string, unknown>[] = [];
    walkBookmarkItems(snapshot, (item) => {
      if ((item.type === "file" || item.type === "folder") && item.path !== path) elsewhere.push(item);
    });
    for (const claim of matchClaimsOneToOne(claims, here, elsewhere, steps, moveIdentities)) {
      let got = arrived.get(claim.op);
      if (!got) arrived.set(claim.op, got = new Set());
      got.add(claim.item);
    }
  }
  return arrived;
}

/**
 * Every identity this move still carries has arrived, in the one matching for the pass.
 * A later move is followed only for a bookmark it carried. One entry cannot satisfy
 * this move and another move that only converges on the same path.
 */
function moveAccountedInPass(
  steps: readonly ReplayStep[],
  index: number,
  snapshot: readonly unknown[],
  contained: ReadonlySet<BookmarkOp>,
  consumed: ReadonlySet<BookmarkOp> | undefined,
  moveIdentities: ReadonlyMap<BookmarkOp, readonly Record<string, unknown>[]> | undefined,
  strangers: CarriedByMove | undefined,
  links: TitleLinkMap | undefined,
): boolean {
  const step = steps[index];
  if (!step || step.op.op !== "move") return false;
  const known = identitiesOfStep(step, moveIdentities);
  if (!known.length) return false;
  const got = arrivedAcrossMoves(steps, snapshot, contained, consumed, moveIdentities, strangers, links).get(step.op);
  return known.every((item) => got?.has(item));
}

/**
 * `item` sits on the path this move left, and following this bookmark's own later moves
 * does not bring it back there. The move did not land for this bookmark. A round trip
 * that returns to the path it left is the destination, so that presence does not count.
 * So is a bookmark already at the path those later moves leave it on, when that bookmark
 * was paired with this identity. A different title that shares the creation time, or
 * shares having none, does not, and neither does one entry paired with a different
 * identity the same move carried.
 */
function waitingOnOriginalPath(
  item: Record<string, unknown>,
  op: Extract<BookmarkOp, { op: "move" }>,
  snapshot: readonly unknown[],
  subsequent: readonly BookmarkOp[],
  carried: CarriedByMove | undefined,
  arrived: ReadonlySet<Record<string, unknown>>,
): boolean {
  if (!sameIdentityAt(snapshot, op.from, item)) return false;
  const followed = followTreePath(item, subsequent, carried);
  const path = typeof followed.path === "string" ? followed.path : "";
  if (path === op.from) return false;
  if (arrived.has(item)) return false;
  return true;
}

/**
 * Renames a covered removal already accounts for. The bookmarks they moved were inside that
 * removal, or already sit at the new path, and the snapshot does not still have one waiting
 * on the old path. Replaying them would rename a different file that now uses the old path.
 * The set is every bookmark the move remembers, including one this reconstruction did not
 * move. One of them still on the old path keeps the rename, unless following that bookmark's
 * own later moves brings it back there. A bookmark the removal did not
 * take, and that is not already at the new path, keeps it too.
 *
 * Judged from the last rename back. A later rename this pass already consumed is followed
 * only for a bookmark it carried, so an earlier one in the chain is consumed once every
 * bookmark it remembers reached its own later destination or was taken by the drop. A
 * survivor a later rename has not contained,
 * still short of that rename, keeps the earlier one. Presence at the path a move left is
 * judged after that follow, so a finished round trip does not keep the other bookmark's
 * rename. A drop accounts for a bookmark only when
 * the move is in the chain recorded for that drop. Come back means on a path that chain
 * recorded. A different file, creation time matching or both missing, does not, and neither
 * does a file whose own rename only shared a path.
 */
function movesConsumedByCoveredRemoval(
  steps: readonly ReplayStep[],
  landed: Set<BookmarkOp>,
  snapshot: unknown[],
  remembered?: ReadonlyMap<BookmarkOp, readonly Record<string, unknown>[]>,
  priorRemovals?: readonly CoveredRemoval[],
  strangers?: CarriedByMove,
  links?: TitleLinkMap,
): Set<BookmarkOp> {
  const consumed = new Set<BookmarkOp>();
  for (let index = steps.length - 1; index >= 0; index--) {
    const step = steps[index];
    const op = step.op;
    if (op.op !== "move" || landed.has(op)) continue;
    const known = remembered?.get(op) ?? createdByMove(step.before, step.after, op);
    if (!known.length) continue;
    const subsequent = laterContainedOps(steps, index, landed, consumed);
    // One matching for every move still in this pass. An entry already taken by
    // another move cannot retire this one, and the same pairs decide who is still waiting.
    const arrived = arrivedAcrossMoves(steps, snapshot, landed, consumed, remembered, strangers, links).get(op) ?? new Set<Record<string, unknown>>();
    // Still on the path this move left, after this bookmark's own later moves. A round
    // trip that returns there has arrived, and does not keep the rename for the others.
    if (known.some((item) => waitingOnOriginalPath(item, op, snapshot, subsequent, remembered, arrived))) continue;
    const taken = known.every((item) => {
      // At the destination, followed through later renames this pass already resolved
      // that carried this bookmark. One of those that is still open would move this
      // survivor again, so this rename stays.
      if (arrived.has(item)) {
        return !unresolvedCarry(steps, index, item, landed, consumed, priorRemovals, remembered);
      }
      // Back on a path this bookmark's own chain recorded. Another file is not this one.
      if (returnedOnRecord(priorRemovals, op, item, snapshot)) return false;
      return removalEvidenceTakes(priorRemovals, snapshot, item, op);
    });
    if (taken) consumed.add(step.op);
  }
  return consumed;
}

/**
 * Ops after `index` that are already resolved, in replay order. `consumed` holds renames
 * resolved later in a last-to-first walk, so an earlier rename can follow them.
 */
function laterContainedOps(
  steps: readonly { op: BookmarkOp }[],
  index: number,
  landed: ReadonlySet<BookmarkOp>,
  consumed?: ReadonlySet<BookmarkOp>,
): BookmarkOp[] {
  const ops: BookmarkOp[] = [];
  for (let later = index + 1; later < steps.length; later++) {
    const op = steps[later].op;
    if (landed.has(op) || consumed?.has(op)) ops.push(op);
  }
  return ops;
}

/**
 * A later rename in this bookmark's own chain has not landed or been consumed.
 * The earlier rename stays: that survivor is not contained yet. A move that only
 * reused the path is not in the chain, so it does not keep this one open.
 */
function unresolvedCarry(
  steps: readonly ReplayStep[],
  index: number,
  item: Record<string, unknown>,
  landed: Set<BookmarkOp>,
  consumed: Set<BookmarkOp>,
  prior: readonly CoveredRemoval[] | undefined,
  carried?: CarriedByMove,
): boolean {
  const op = steps[index]?.op;
  const lineage = op && op.op === "move" ? recordedLineage(prior, op, item) ?? carryLineage(steps, index, item, carried) : carryLineage(steps, index, item, carried);
  for (let later = index + 1; later < steps.length; later++) {
    const next = steps[later];
    if (next.op.op !== "move" || landed.has(next.op) || consumed.has(next.op)) continue;
    if (lineage.some((step) => step.op === next.op)) return true;
  }
  return false;
}

/** The same moved bookmark across a chain: type, creation time and heading. The path each rename recorded differs. */
function sameCreatedBookmark(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (a.type !== b.type) return false;
  if ((a.subpath ?? "") !== (b.subpath ?? "")) return false;
  if (a.ctime == null || b.ctime == null) return a.ctime == null && b.ctime == null;
  return a.ctime === b.ctime;
}

/**
 * True when `drop` removed `tracked`, the dropped entry itself or a descendant, nested groups included.
 * The title is the one the chain had at the drop. A different bookmark that shares the path and the
 * creation time, or shares having none, is not this removal.
 */
function removalTakes(before: readonly unknown[], op: Extract<BookmarkOp, { op: "drop" }>, tracked: Record<string, unknown>): boolean {
  const ident = itemFromSig(op.item.sig);
  const path = typeof tracked.path === "string" ? tracked.path : "";
  const title = recordedTitle(tracked.title);
  const matches = (candidate: Record<string, unknown>) => sameMovedMember(candidate, tracked, path) && recordedTitle(candidate.title) === title;
  if (ident && matches(ident)) return true;
  return descendantMembers(before, op).some(matches);
}

/** Where `origin` left `item` by the time of the drop, following only later moves in `lineage`. */
function pathAtDrop(lineage: readonly CoveredStep[], origin: Extract<BookmarkOp, { op: "move" }>, steps: readonly ReplayStep[], dropAt: number): string {
  let path = origin.to;
  const originAt = steps.findIndex((candidate) => candidate.op === origin);
  for (const step of lineage) {
    if (step.op === origin) continue;
    const at = steps.findIndex((candidate) => candidate.op === step.op);
    if (at <= originAt || at >= dropAt) continue;
    if (step.from === path) path = step.to;
  }
  return path;
}

function coveredCopy(item: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = { type: item.type, path: item.path, title: recordedTitle(item.title) };
  if (item.ctime != null) copy.ctime = item.ctime;
  if (typeof item.subpath === "string" && item.subpath) copy.subpath = item.subpath;
  return copy;
}

/** The title the chain had when the drop took it, after title edits between the move and the drop. */
function titleAtRemoval(
  item: Record<string, unknown>,
  move: Extract<BookmarkOp, { op: "move" }>,
  steps: readonly ReplayStep[],
  index: number,
  dropAt: number,
  identities: CarriedByMove,
): string {
  const paths = chainPathsAfter(item, move, steps, index, dropAt, identities);
  let title = recordedTitle(item.title);
  for (let later = index + 1; later < dropAt; later++) {
    const next = steps[later]?.op;
    if (!next || next.op !== "title") continue;
    const named = itemFromSig(next.item.sig);
    if (!named || recordedTitle(named.title) !== title || !sameCreatedBookmark(named, item)) continue;
    const namedPath = typeof named.path === "string" ? named.path : "";
    if (namedPath && !paths.has(namedPath)) continue;
    title = shownTitle(next.title);
  }
  return title;
}

/**
 * Bookmarks the drop at `dropAt` took, each with the moves that carried it.
 * The lineage is decided from the lists at this moment and then kept. A file inside
 * the group at another path is not one of them, even when the creation time matches
 * or both are missing. A rename that only shared an endpoint is not in the lineage.
 */
function identitiesCoveredByDrop(
  steps: readonly ReplayStep[],
  dropAt: number,
  identities: ReadonlyMap<BookmarkOp, readonly Record<string, unknown>[]>,
): CoveredIdentity[] {
  const current = steps[dropAt];
  if (!current || current.op.op !== "drop") return [];
  const drop = current.op;
  const found: CoveredIdentity[] = [];
  for (let index = 0; index < dropAt; index++) {
    const step = steps[index];
    if (step.op.op !== "move") continue;
    const known = identities.get(step.op) ?? createdByMove(step.before, step.after, step.op);
    for (const item of known) {
      if ((item.type !== "file" && item.type !== "folder") || typeof item.path !== "string") continue;
      const lineage = carryLineage(steps, index, item, identities);
      const tracked = { ...item, path: pathAtDrop(lineage, step.op, steps, dropAt), title: titleAtRemoval(item, step.op, steps, index, dropAt, identities) };
      if (!removalTakes(current.before, drop, tracked)) continue;
      const copy = coveredCopy(item);
      const sameChain = (got: CoveredIdentity) => sameCreatedBookmark(got.item, copy)
        && recordedTitle(got.item.title) === recordedTitle(copy.title)
        && got.lineage.length === lineage.length
        && got.lineage.every((entry, at) => entry.op === lineage[at]?.op);
      if (found.some(sameChain)) continue;
      found.push({ item: copy, lineage });
    }
  }
  return found;
}

/** The drop's own bookmark is back, so the removal no longer explains who it took. A group matches on creation time. A file matches on a path its recorded chain named, not on creation time alone. */
function removalTargetReturned(drop: CoveredRemoval, snapshot: unknown[]): boolean {
  const ident = itemFromSig(drop.op.item.sig);
  if (!ident) return bookmarkIdentityPresent(snapshot, drop.op.item.sig);
  if (ident.type === "group") return bookmarkIdentityPresent(snapshot, drop.op.item.sig);
  const paths = new Set<string>();
  if (typeof ident.path === "string" && ident.path) paths.add(ident.path);
  for (const member of drop.taken) {
    if (!sameCreatedBookmark(member.item, ident)) continue;
    for (const path of chainPaths(drop, member)) paths.add(path);
  }
  return bookmarkOnPaths(snapshot, ident, paths);
}

/** Bookmarks `drop` still accounts for. The group is gone, and so is the bookmark. One back on a path its chain recorded is left out. A different file is not that return. */
function liveRemovalIdentities(drop: CoveredRemoval, snapshot: unknown[]): CoveredIdentity[] {
  if (removalTargetReturned(drop, snapshot)) return [];
  return drop.taken.filter((member) => !bookmarkOnPaths(snapshot, member.item, chainPaths(drop, member)));
}

/**
 * A covered drop took `item` by `move`: that move is in the chain recorded for the drop.
 * A file the drop took on another chain does not count, even when the path and the creation
 * time match, or both creation times are missing. A group or bookmark that has since come
 * back does not count.
 */
function removalEvidenceTakes(prior: readonly CoveredRemoval[] | undefined, snapshot: unknown[], item: Record<string, unknown>, move: Extract<BookmarkOp, { op: "move" }>): boolean {
  if (!prior?.length) return false;
  return prior.some((drop) => {
    if (removalTargetReturned(drop, snapshot)) return false;
    return drop.taken.some((member) => member.lineage.some((step) => step.op === move)
      && sameCreatedBookmark(member.item, item)
      && recordedTitle(member.item.title) === recordedTitle(item.title)
      && !bookmarkOnPaths(snapshot, item, chainPaths(drop, member)));
  });
}

/** As bookmarkTree's `signature`: every field but a group's contents, keys sorted. */
function bookmarkSignature(item: Record<string, unknown>): string {
  return JSON.stringify(Object.keys(item).filter((key) => key !== "items").sort().map((key) => [key, item[key]]));
}

function itemFromSig(sig: string): Record<string, unknown> | null {
  try {
    const fields = JSON.parse(sig) as unknown;
    if (!Array.isArray(fields)) return null;
    const item: Record<string, unknown> = {};
    for (const field of fields) if (Array.isArray(field) && typeof field[0] === "string") item[field[0]] = field[1];
    return item;
  } catch {
    return null;
  }
}

/**
 * The same bookmark an insert would refuse to add again, as bookmarkTree's `same`.
 * A group is when it was made. Anything else is the path, heading, search or address,
 * whatever it is titled and whenever the file was created. A title, a drop, or a placement
 * does not use this: those carry creation time (`sameTitleIdentity`).
 */
function sameBookmark(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (a.type !== b.type) return false;
  if (a.type === "group") return a.ctime != null && a.ctime === b.ctime;
  return (["path", "subpath", "query", "url"] as const).every((key) => (a[key] ?? "") === (b[key] ?? ""));
}

/**
 * The bookmark a title, a drop, or a placement names, title aside.
 * Every field but the title, creation time included, so a missing creation time does not
 * match a present one and two files at one path that were created apart stay apart.
 * A group is when it was made: no creation time means it is not that group.
 */
function sameTitleIdentity(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (a.type !== b.type) return false;
  if (a.type === "group") return a.ctime != null && a.ctime === b.ctime;
  return bookmarkSignature({ ...a, title: null }) === bookmarkSignature({ ...b, title: null });
}

/**
 * A title whose file or folder a covered move already carried, aimed at the path the
 * snapshot holds. The move will not replay. Nothing at the old path, and this identity
 * at the new one: the sig follows it. A later move that carried a different bookmark does
 * not aim this one. A different creation time does not.
 */
function retargetTitleAfterMoves(
  op: Extract<BookmarkOp, { op: "title" }>,
  laterMoves: readonly Extract<BookmarkOp, { op: "move" }>[],
  snapshot: readonly unknown[],
  carried?: CarriedByMove,
): Extract<BookmarkOp, { op: "title" }> {
  const ident = itemFromSig(op.item.sig);
  if (!ident || (ident.type !== "file" && ident.type !== "folder") || typeof ident.path !== "string") return op;
  const path = carriedDestination(ident.path, ident, laterMoves, carried);
  if (path === ident.path) return op;
  const aimed = { ...ident, path };
  let atOld = false;
  let atNew = false;
  walkBookmarkItems(snapshot, (item) => {
    if (sameTitleIdentity(item, ident)) atOld = true;
    if (sameTitleIdentity(item, aimed)) atNew = true;
  });
  if (atOld || !atNew) return op;
  return carryBookmarkOpIndex(op, { ...op, item: { ...op.item, sig: bookmarkSignature(aimed) } });
}

function signaturePresent(items: readonly unknown[], sig: string): boolean {
  let found = false;
  walkBookmarkItems(items, (item) => { if (bookmarkSignature(item) === sig) found = true; });
  return found;
}

/**
 * The drop has not landed while an earlier edit still brings this bookmark to the path it names.
 * The snapshot holds it somewhere else, or under the title it had before. A different bookmark
 * that only shares a creation time, or shares having none, is not this one: the title is what
 * the chain recorded. With nothing earlier to bring it here, absence at the named path is enough.
 */
function dropArrivesByEarlierEdit(ident: Record<string, unknown>, snapshot: readonly unknown[], earlier: readonly BookmarkOp[], carried?: CarriedByMove): boolean {
  const wanted = typeof ident.path === "string" ? ident.path : "";
  if (!wanted || (ident.type !== "file" && ident.type !== "folder")) return false;
  const targets: { path: string; title: string }[] = [];
  walkBookmarkItems(snapshot, (item) => {
    if (!sameMovedMember(item, ident, typeof item.path === "string" ? item.path : "")) return;
    const path = typeof item.path === "string" ? item.path : "";
    if (!path) return;
    targets.push({ path, title: recordedTitle(item.title) });
  });
  for (const target of targets) {
    let path = target.path;
    let title = target.title;
    for (const op of earlier) {
      if (op.op === "move") {
        if (op.from !== path || !moveCarriesItem(op, { ...ident, path, title }, carried)) continue;
        const known = carried?.get(op);
        if (known?.length && !known.some((made) => sameMovedMember({ ...made, path: op.from }, ident, op.from) && recordedTitle(made.title) === title)) continue;
        path = op.to;
        continue;
      }
      if (op.op !== "title") continue;
      const named = itemFromSig(op.item.sig);
      if (!named || recordedTitle(named.title) !== title) continue;
      if ((typeof named.path === "string" ? named.path : "") !== path) continue;
      if (!sameMovedMember(named, ident, path)) continue;
      title = shownTitle(op.title);
    }
    if (path === wanted && recordedTitle(ident.title) === title && (path !== target.path || title !== target.title)) return true;
  }
  return false;
}

/**
 * The bookmark the drop names is still in the snapshot.
 * The title has to match, or an earlier title edit has to explain the name the snapshot shows.
 * A different bookmark that shares the path and the creation time, or shares having none, is not
 * this one: its title was not the one the drop recorded, and no edit renamed it to that.
 */
function dropTargetPresent(op: Extract<BookmarkOp, { op: "drop" }>, snapshot: readonly unknown[], earlier: readonly BookmarkOp[]): boolean {
  const ident = itemFromSig(op.item.sig);
  if (!ident) return signaturePresent(snapshot, op.item.sig);
  const wantedPath = typeof ident.path === "string" ? ident.path : "";
  const wantedTitle = recordedTitle(ident.title);
  let found = false;
  walkBookmarkItems(snapshot, (item) => {
    if (found) return;
    const path = typeof item.path === "string" ? item.path : "";
    if (path !== wantedPath || !sameMovedMember(item, ident, path)) return;
    let title = recordedTitle(item.title);
    if (title === wantedTitle) {
      found = true;
      return;
    }
    // A title edit Grove already made explains the name. The edit stores the
    // trimmed title, and the op may still carry the spaces it was given. A move
    // does not: a bookmark the rename has not put here yet is
    // `dropArrivesByEarlierEdit`, not presence.
    for (let index = earlier.length - 1; index >= 0 && !found; index--) {
      const step = earlier[index];
      if (!step || step.op !== "title") continue;
      if (shownTitle(step.title) !== title && recordedTitle(step.title) !== title) continue;
      const named = itemFromSig(step.item.sig);
      if (!named || !sameMovedMember(named, ident, path)) continue;
      const namedPath = typeof named.path === "string" ? named.path : "";
      if (namedPath && namedPath !== path) continue;
      title = recordedTitle(named.title);
      if (title === wantedTitle) found = true;
    }
  });
  return found;
}

/** A drop landed when the bookmark it names is gone, and no earlier edit in this replay still brings it there. */
function dropEffectContained(op: Extract<BookmarkOp, { op: "drop" }>, snapshot: unknown[], earlier: readonly BookmarkOp[], carried?: CarriedByMove): boolean {
  if (dropTargetPresent(op, snapshot, earlier)) return false;
  const ident = itemFromSig(op.item.sig);
  if (!ident) return !signaturePresent(snapshot, op.item.sig);
  if (dropArrivesByEarlierEdit(ident, snapshot, earlier, carried)) return false;
  return true;
}

/** The entry `sig` names is still in the list, including after a title change. */
function bookmarkIdentityPresent(items: readonly unknown[], sig: string): boolean {
  const identity = itemFromSig(sig);
  if (!identity) return signaturePresent(items, sig);
  let found = false;
  walkBookmarkItems(items, (item) => { if (sameTitleIdentity(item, identity)) found = true; });
  return found;
}

/** The title aimed along later moves that carried its bookmark. The same op when none of them did. */
function titleAimed(op: Extract<BookmarkOp, { op: "title" }>, subsequent: readonly BookmarkOp[], carried?: CarriedByMove): Extract<BookmarkOp, { op: "title" }> {
  const ident = itemFromSig(op.item.sig);
  if (!ident || typeof ident.path !== "string") return op;
  const path = carriedDestination(ident.path, ident, subsequent, carried);
  if (path === ident.path) return op;
  return carryBookmarkOpIndex(op, { ...op, item: { ...op.item, sig: bookmarkSignature({ ...ident, path }) } });
}

function titledEffectContained(op: Extract<BookmarkOp, { op: "title" }>, snapshot: unknown[], subsequent: readonly BookmarkOp[] = [], carried?: CarriedByMove): boolean {
  if (titleMatches(op, snapshot)) return true;
  const aimed = titleAimed(op, subsequent, carried);
  return aimed !== op && titleMatches(aimed, snapshot);
}

function titleMatches(op: Extract<BookmarkOp, { op: "title" }>, snapshot: unknown[]): boolean {
  const identity = itemFromSig(op.item.sig);
  if (!identity) return false;
  const title = op.title.trim();
  let found = false;
  walkBookmarkItems(snapshot, (item) => {
    if (!sameTitleIdentity(item, identity)) return;
    const named = typeof item.title === "string" ? item.title : "";
    if (title ? named === title : !named) found = true;
  });
  return found;
}

function insertedBookmarkPresent(items: readonly unknown[], item: Record<string, unknown>): boolean {
  const sig = bookmarkSignature(item);
  let found = false;
  walkBookmarkItems(items, (got) => { if (sameBookmark(got, item) || bookmarkSignature(got) === sig) found = true; });
  return found;
}

/**
 * A place landed when placing it again changes nothing. A renamed entry, group or anchor still counts:
 * replay finds those by every field but the title. The same list object means the entry or the group
 * could not be resolved, so the place did not land and has to stay.
 *
 * `subsequent` is every later op the snapshot also contains, in replay order. Replaying this place
 * alone appends it after siblings those ops added. Entries they introduced are taken out first, at
 * the path a later rename left them on, then the place and those ops are replayed, which puts the
 * snapshot back when that is what landed. A later place names its entry by the path it had then, so
 * a rename of that entry is rewound before the place is tried and replayed with the rest.
 * A different bookmark that reused a renamed path stays on it through that rewind and that replay.
 */
function placedEffectContained(op: Extract<BookmarkOp, { op: "place" }>, snapshot: unknown[], subsequent: readonly BookmarkOp[] = [], carried?: CarriedByMove): boolean {
  const direct = applyBookmarkOps(snapshot, [op]);
  if (direct !== snapshot && (!subsequent.length || stableJson(direct) === stableJson(snapshot))) return stableJson(direct) === stableJson(snapshot);
  if (!subsequent.length || (direct === snapshot && !subsequent.some((step) => step.op === "move"))) return false;
  const introduced = introducedBy(subsequent, carried).filter((it) => !introducesPlacedItem(op, it));
  const stripped = introduced.length ? withoutIntroduced(snapshot, introduced) : snapshot;
  const basis = rewindMoves(stripped, subsequent, carried);
  const placed = basis === snapshot ? direct : applyBookmarkOps(basis, [op]);
  if (placed === basis) return false;
  return stableJson(replayContainedOps(placed, subsequent, snapshot, carried)) === stableJson(snapshot);
}

/**
 * Ops the snapshot contains. A place is judged with every later contained op, so an insert, an add
 * or a title after it does not hide the place. A later move is followed only for a bookmark it
 * carried. Moves in this pass share one arrival matching, so an entry is used once across them.
 * An op that did not change the list the window held is not one of them, except a
 * remembered rename whose bookmarks are all already at the new path: this reconstruction had
 * none of them left to move, and the rename is still done.
 */
function effectsContained(
  steps: readonly ReplayStep[],
  snapshot: unknown[],
  moveIdentities?: ReadonlyMap<BookmarkOp, readonly Record<string, unknown>[]>,
  strangers?: CarriedByMove,
  links?: TitleLinkMap,
): Set<BookmarkOp> {
  const changed = steps.filter((step) => stableJson(step.before) !== stableJson(step.after));
  const contained = new Set<BookmarkOp>();
  const later: BookmarkOp[] = [];
  for (let i = changed.length - 1; i >= 0; i--) {
    const step = changed[i];
    if (!step) continue;
    const at = steps.indexOf(step);
    const earlier = at < 0 ? [] : steps.slice(0, at).map((candidate) => candidate.op);
    const landed = step.op.op === "move"
      ? at >= 0 && moveAccountedInPass(steps, at, snapshot, contained, undefined, moveIdentities, strangers, links)
      : step.op.op === "place"
        ? placedEffectContained(step.op, snapshot, later, moveIdentities)
        : bookmarkEffectContained(step.op, step.before, step.after, snapshot, later, moveIdentities, earlier);
    if (!landed) continue;
    contained.add(step.op);
    later.unshift(step.op);
  }
  // Judged after the ops that changed the list, last move first, so an earlier rename can follow
  // a later one that also moved nothing this time. These moves are not added to `later`: they did
  // not change the list a place or an insert is judged against. The matching still includes them,
  // so an entry they claim is not free for a move that only converges on that path.
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (!step || step.op.op !== "move" || contained.has(step.op)) continue;
    if (stableJson(step.before) !== stableJson(step.after)) continue;
    if (moveAccountedInPass(steps, i, snapshot, contained, undefined, moveIdentities, strangers, links)) contained.add(step.op);
  }
  return contained;
}

/** An entry a later insert or add put into the list, followed through moves that carried it, nested entries included. */
type Introduced = { kind: "tree"; item: Record<string, unknown> } | { kind: "plain"; type: "file" | "folder"; path: string; ctime: number };

/** An insert or an add the snapshot still holds, after later moves that carried it have renamed it and later removals have been applied. */
function introducedEffectContained(op: Extract<BookmarkOp, { op: "insert" | "add" }>, snapshot: unknown[], subsequent: readonly BookmarkOp[], carried?: CarriedByMove): boolean {
  const start = introducedBy([op], carried)[0];
  if (!start) return false;
  const followed = followIntroduced(start, subsequent, carried);
  return followed !== null && introducedPresent(snapshot, followed);
}

function introducedPresent(items: readonly unknown[], it: Introduced): boolean {
  if (it.kind === "plain") return itemsWithPath(items, it.path).some((item) => !item.subpath && (item.ctime == null || it.ctime == null || item.ctime === it.ctime));
  return insertedBookmarkPresent(items, it.item);
}

function followIntroduced(start: Introduced, subsequent: readonly BookmarkOp[], carried?: CarriedByMove): Introduced | null {
  const items: Introduced[] = [start.kind === "tree" ? { kind: "tree", item: { ...start.item } } : { ...start }];
  for (const op of subsequent) absorbIntroduced(items, op, carried);
  return items[0] ?? null;
}

function introducedBy(subsequent: readonly BookmarkOp[], carried?: CarriedByMove): Introduced[] {
  const items: Introduced[] = [];
  for (const op of subsequent) {
    if (op.op === "insert") items.push({ kind: "tree", item: { ...op.item } });
    else if (op.op === "add") items.push({ kind: "plain", type: op.item.type, path: op.item.path, ctime: op.item.ctime });
    else absorbIntroduced(items, op, carried);
  }
  return items;
}

/** Rename, remove or drop entries `introducedBy` is following. A move renames a bookmark only when that move carried it. */
function absorbIntroduced(items: Introduced[], op: BookmarkOp, carried?: CarriedByMove) {
  if (op.op === "move") {
    for (const it of items) {
      if (it.kind === "plain") {
        if (it.path !== op.from || !moveCarriesItem(op, { type: it.type, path: it.path, ctime: it.ctime }, carried)) continue;
        it.path = op.to;
      } else it.item = renameCarriedTree(it.item, op, carried);
    }
  } else if (op.op === "remove") {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      const gone = it.kind === "plain" ? it.path === op.path : (it.item.type === "file" || it.item.type === "folder") && it.item.path === op.path && !it.item.subpath;
      if (gone) items.splice(i, 1);
    }
  } else if (op.op === "drop") {
    const ident = itemFromSig(op.item.sig);
    if (!ident) return;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind === "tree" && treeItemMatches(it.item, ident)) items.splice(i, 1);
    }
  }
}

/**
 * A later move takes `item` when its memory names that bookmark.
 * Nothing recorded renames every file on the path. A memory that names other
 * bookmarks does not take this one, even when the path matches. The path is not
 * part of the comparison: a chain changes it. The title is not part of it either:
 * a title edit between the two moves renames the bookmark the move recorded, and
 * the callers that already know the title use `carriesRecordedTitle`.
 */
function moveCarriesItem(
  move: Extract<BookmarkOp, { op: "move" }>,
  item: Record<string, unknown>,
  carried: CarriedByMove | undefined,
): boolean {
  if (!carried) return true;
  const known = carried.get(move);
  if (!known?.length) return true;
  return known.some((made) => sameCreatedBookmark(made, item));
}

/**
 * `move` recorded this bookmark's title, not only its creation time.
 * A later move of a different title that shares the creation time, or shares
 * having none, does not carry this one. No recorded title keeps `moveCarriesItem`.
 */
function carriesRecordedTitle(
  move: Extract<BookmarkOp, { op: "move" }>,
  item: Record<string, unknown>,
  carried: CarriedByMove | undefined,
): boolean {
  if (!moveCarriesItem(move, item, carried)) return false;
  const known = carried?.get(move);
  if (!known?.length || !Object.prototype.hasOwnProperty.call(item, "title")) return true;
  const title = recordedTitle(item.title);
  return known.some((made) => sameCreatedBookmark(made, item) && recordedTitle(made.title) === title);
}

/** `path` followed through later moves that carried `item`. */
function carriedDestination(path: string, item: Record<string, unknown>, moves: readonly BookmarkOp[], carried: CarriedByMove | undefined): string {
  let current = path;
  for (const later of moves) {
    if (later.op !== "move" || later.from !== current) continue;
    if (!moveCarriesItem(later, item, carried)) continue;
    current = later.to;
  }
  return current;
}

/**
 * `item` with `move.from` renamed to `move.to` where that move carried the bookmark.
 * A move with nothing recorded renames every file on the path. Nested entries included.
 */
function renameCarriedTree(item: Record<string, unknown>, move: Extract<BookmarkOp, { op: "move" }>, carried: CarriedByMove | undefined): Record<string, unknown> {
  const self = (item.type === "file" || item.type === "folder") && item.path === move.from && moveCarriesItem(move, item, carried);
  const renamed = self ? { ...item, path: move.to } : item;
  if (!Array.isArray(renamed.items)) return renamed;
  let changed = renamed !== item;
  const items = renamed.items.map((child) => {
    if (!child || typeof child !== "object" || Array.isArray(child)) return child;
    const next = renameCarriedTree(child as Record<string, unknown>, move, carried);
    if (next !== child) changed = true;
    return next;
  });
  return changed ? { ...renamed, items } : renamed;
}

/** Where `item` sits after later moves that carried it, nested files included. */
function followTreePath(item: Record<string, unknown>, subsequent: readonly BookmarkOp[], carried?: CarriedByMove): Record<string, unknown> {
  let current = item;
  for (const op of subsequent) {
    if (op.op !== "move" || !carriesRecordedTitle(op, current, carried)) continue;
    current = renameCarriedTree(current, op, carried);
  }
  return current;
}

/**
 * Later moves undone, last first, so a place can find the entry by the path it had then.
 * Skipped when the same bookmark is still on the old path: those items were not this move.
 * A different bookmark that reused the path stays, and the entries at the new path move back.
 * A move that remembers who it carried rewinds only those bookmarks.
 */
function rewindMoves(items: unknown[], subsequent: readonly BookmarkOp[], carried?: CarriedByMove): unknown[] {
  let list = items;
  for (let i = subsequent.length - 1; i >= 0; i--) {
    const op = subsequent[i];
    if (op.op !== "move") continue;
    const known = carried?.get(op) ?? [];
    const selective = known.length > 0;
    const taken = (item: Record<string, unknown>) => !selective || known.some((made) => sameCreatedBookmark(made, item));
    const atTo = itemsWithPath(list, op.to).filter(taken);
    if (!atTo.length) continue;
    const atFrom = itemsWithPath(list, op.from);
    if (atFrom.some((occupant) => atTo.some((item) => sameMovedMember(occupant, item, op.from)))) continue;
    if (!selective) {
      list = atFrom.length ? remapPath(list, op.to, op.from) : applyBookmarkOps(list, [{ op: "move", from: op.to, to: op.from }]);
      continue;
    }
    list = mapBookmarkItems(list, (item) => {
      if ((item.type !== "file" && item.type !== "folder") || item.path !== op.to || !taken(item)) return item;
      return { ...item, path: op.from };
    });
  }
  return list;
}

/** `from` renamed to `to` on files and folders, including nested ones. Other bookmarks stay. */
function remapPath(items: unknown[], from: string, to: string): unknown[] {
  return mapBookmarkItems(items, (item) => (
    (item.type === "file" || item.type === "folder") && item.path === from ? { ...item, path: to } : item
  ));
}

/**
 * `subsequent` applied to `list`. A move that remembers who it carried renames only those
 * bookmarks. One with nothing recorded renames every matching path except a bookmark the
 * snapshot already has on the old path: that one reused it, and is not the bookmark this move
 * rewound. Every other op is applied as written.
 */
function replayContainedOps(list: unknown[], subsequent: readonly BookmarkOp[], snapshot: unknown[], carried?: CarriedByMove): unknown[] {
  let current = list;
  for (const op of subsequent) {
    if (op.op !== "move") {
      current = applyBookmarkOps(current, [op]);
      continue;
    }
    const known = carried?.get(op) ?? [];
    const selective = known.length > 0;
    const spared = itemsWithPath(snapshot, op.from);
    current = mapBookmarkItems(current, (item) => {
      if ((item.type !== "file" && item.type !== "folder") || item.path !== op.from) return item;
      if (selective && !known.some((made) => sameCreatedBookmark(made, item))) return item;
      if (spared.some((other) => sameMovedMember(other, item, op.from))) return item;
      return { ...item, path: op.to };
    });
  }
  return current;
}

function mapBookmarkItems(items: readonly unknown[], visit: (item: Record<string, unknown>) => Record<string, unknown>): unknown[] {
  let changed = false;
  const out = items.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
    const item = visit(raw as Record<string, unknown>);
    if (!Array.isArray(item.items)) {
      if (item !== raw) changed = true;
      return item;
    }
    const children = mapBookmarkItems(item.items, visit);
    if (item !== raw || children !== item.items) {
      changed = true;
      return children === item.items ? item : { ...item, items: children };
    }
    return raw;
  });
  return changed ? out : (items as unknown[]);
}

/** True when `it` is the bookmark `op` moves, so stripping it would leave the place with nothing to find. */
function introducesPlacedItem(op: Extract<BookmarkOp, { op: "place" }>, it: Introduced): boolean {
  const ident = itemFromSig(op.item.sig);
  if (!ident) return false;
  if (it.kind === "tree") return treeItemMatches(it.item, ident);
  return ident.path === it.path && ident.ctime === it.ctime && !ident.subpath;
}

/** The same entry a placement or a drop names, title aside. Creation time counts: a missing one does not match a present one. */
function treeItemMatches(got: Record<string, unknown>, target: Record<string, unknown>): boolean {
  return sameTitleIdentity(got, target);
}

/** `snapshot` without entries `introduced` names, one each. The list itself when none of them are there. */
function withoutIntroduced(snapshot: unknown[], introduced: readonly Introduced[]): unknown[] {
  let list = snapshot;
  for (const it of introduced) {
    list = it.kind === "plain"
      ? removeFirst(list, (item) => (item.type === "file" || item.type === "folder") && item.path === it.path && !item.subpath && item.ctime === it.ctime)
      : removeFirst(list, (item) => treeItemMatches(item, it.item));
  }
  return list;
}

function removeFirst(items: readonly unknown[], match: (item: Record<string, unknown>) => boolean): unknown[] {
  let removed = false;
  const walk = (list: readonly unknown[]): unknown[] => {
    const out: unknown[] = [];
    for (const raw of list) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        out.push(raw);
        continue;
      }
      const item = raw as Record<string, unknown>;
      if (!removed && match(item)) {
        removed = true;
        continue;
      }
      out.push(Array.isArray(item.items) ? { ...item, items: walk(item.items) } : raw);
    }
    return out;
  };
  const next = walk(items);
  return removed ? next : (items as unknown[]);
}

/**
 * Conflict key for a placement. The same bookmark bookmarkTree finds loosely: every field but the
 * title, creation time included (`kindOf`). Two files that share a path and differ in when they were
 * created do not floor each other. A title change does not make a new key.
 */
function placementKeys(sig: string): string[] {
  const item = itemFromSig(sig);
  if (!item) return [`sig:${sig}`];
  return [`kind:${bookmarkSignature({ ...item, title: null })}`];
}

/**
 * The title a drop's path floor records. A missing title and an empty one are absent,
 * as recordedTitle treats them. A title of spaces stays, so it does not share an
 * untitled bookmark's floor (S1208 TK). The placement key leaves the title out, so
 * two bookmarks that share a creation time, or that both have none, would retire
 * each other's drops.
 */
function dropPathKey(item: Record<string, unknown>, path: string): string {
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(item)) {
    if (key === "items" || key === "path") continue;
    copy[key] = item[key];
  }
  copy.path = path;
  if (typeof copy.title !== "string" || copy.title === "") delete copy.title;
  return `drop-path:${bookmarkSignature(copy)}`;
}

/**
 * Path floors of the bookmarks `op` carried, at the path each one left and the path it
 * landed on. An older drop names the bookmark by the path and the title it had then.
 * A different creation time does not share the key, and neither does a different title
 * when the creation time matches or both are missing. A file already at the destination
 * is not one of these.
 */
function movedDropKeys(op: { from: string; to: string }, items: readonly Record<string, unknown>[]): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  const add = (item: Record<string, unknown>, path: string) => {
    const key = dropPathKey(item, path);
    if (seen.has(key)) return;
    seen.add(key);
    keys.push(key);
  };
  for (const item of items) {
    if (typeof item.path !== "string" || !item.path) continue;
    add(item, item.path);
    add(item, op.from);
    add(item, op.to);
  }
  return keys;
}

/**
 * Title versus title, and a title rejecting a drop of this bookmark.
 * Every field but the title, creation time included, so two bookmarks at one
 * path, query or url that were created apart do not share it. A signature that
 * did not parse stays on that sig, which already names one bookmark.
 */
function titleIdentityKeys(sig: string): string[] {
  return placementKeys(sig).map((key) => `title-id:${key}`);
}

/** A tree ref's signature is the entry's fields, as bookmarkTree's `signature` writes them. Placements use `placementKeys`. */
function refKeys(sig: string): string[] {
  try {
    const fields = JSON.parse(sig) as unknown;
    if (!Array.isArray(fields)) return [`sig:${sig}`];
    const item: Record<string, unknown> = {};
    for (const field of fields) if (Array.isArray(field) && typeof field[0] === "string") item[field[0]] = field[1];
    const keys = itemKeys(item);
    return keys.length ? keys : [`sig:${sig}`];
  } catch {
    return [`sig:${sig}`];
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
// Startup replays and background retries write .obsidian files without the store: their failures are shown too.
setObsidianReport((vault, file, result) => {
  if (vault === (pageVault() || backendRoot())) settings.reportObsidian(file, result);
});
