// Coalesce search-view requests. A newer query starts without waiting for the
// scan already running, so that scan can stop. Keystrokes that land before the
// next scan starts still become one query. The id sent with a query comes from
// a counter this window keeps across reader recreation and page reloads, so a
// late call from the previous document cannot outrank the new one.
import { api, type SearchNote, type FileEntry } from "../api";
import { compareNames, type SortOrder } from "../paths";
import type { Workspace } from "../workspace";

export interface SearchRequest {
  query: string;
  matchCase: boolean;
  seq: number;
  /** The notes changed, not the search: read what is saved, without saving first. */
  live?: boolean;
}

let mapBuilds = 0;
let collatorSorts = 0;

/** Per-file map builds and collator sorts since the last read. An unchanged file list does neither again. */
export function takeSearchWork(): { mapBuilds: number; collatorSorts: number } {
  const out = { mapBuilds, collatorSorts };
  mapBuilds = 0;
  collatorSorts = 0;
  return out;
}

interface RankedFiles {
  length: number;
  byPath: Map<string, FileEntry>;
  /** Equal names share a rank, so a later integer sort keeps the backend's tie order. */
  nameRank: Map<string, number>;
}

const rankedFiles = new WeakMap<readonly FileEntry[], RankedFiles>();

function rankFiles(files: readonly FileEntry[]): RankedFiles {
  const cached = rankedFiles.get(files);
  if (cached && cached.length === files.length) return cached;
  mapBuilds += 1;
  collatorSorts += 1;
  const byPath = new Map<string, FileEntry>();
  for (const f of files) if (!f.is_dir) byPath.set(f.path, f);
  const rows = [...byPath].map(([path, f], at) => ({ path, name: f.name, at }));
  rows.sort((a, b) => compareNames(a.name, b.name) || a.at - b.at);
  const nameRank = new Map<string, number>();
  let rank = 0;
  let prev = "";
  for (let i = 0; i < rows.length; i++) {
    if (i > 0 && compareNames(prev, rows[i].name) !== 0) rank++;
    prev = rows[i].name;
    nameRank.set(rows[i].path, rank);
  }
  const built = { length: files.length, byPath, nameRank };
  rankedFiles.set(files, built);
  return built;
}

/** Preserve backend tie order while applying the frontend's exclusions and locale sort. */
export function searchResults(files: readonly FileEntry[], notes: readonly SearchNote[], excluded: (path: string) => boolean, sort: SortOrder): SearchNote[] {
  const ranked = rankFiles(files);
  const timeOf = (path: string) => {
    const f = ranked.byPath.get(path)!;
    return sort.startsWith("byCreated") ? f.ctime_ms : f.mtime_ms;
  };
  return notes.filter(n => ranked.byPath.has(n.path) && !excluded(n.path))
    .map(n => ({ path: n.path, count: n.count }))
    .sort((a, b) => {
      const ra = ranked.nameRank.get(a.path)!;
      const rb = ranked.nameRank.get(b.path)!;
      if (sort === "alphabetical") return ra - rb;
      if (sort === "alphabeticalReverse") return rb - ra;
      const age = timeOf(b.path) - timeOf(a.path);
      return (sort.endsWith("Reverse") ? -age : age) || ra - rb;
    });
}

const SEARCH_REQUEST_KEY = "grove.searchRequest";

function storedSearchRequest(): number {
  try {
    const n = Number(sessionStorage.getItem(SEARCH_REQUEST_KEY));
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

let issuedSearchRequest = storedSearchRequest();

function issueSearchRequest(): number {
  issuedSearchRequest += 1;
  try {
    sessionStorage.setItem(SEARCH_REQUEST_KEY, String(issuedSearchRequest));
  } catch {
    // This document still has the in-memory counter. A reload needs the stored one.
  }
  return issuedSearchRequest;
}

/** A reloaded document starts from the counter the previous document stored. */
export function reloadSearchRequests(): void {
  issuedSearchRequest = storedSearchRequest();
}

export function searchReader(ws: Pick<Workspace, "editors">, receive: (request: SearchRequest, notes: SearchNote[]) => void, failed: (request: SearchRequest, error: unknown) => void) {
  let latest: SearchRequest | null = null;
  let version = 0;
  let pumping = false;
  let wake: (() => void) | null = null;
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (latest) {
        const request: SearchRequest = latest;
        const mine = version;
        latest = null;
        try {
          if (!request.live) await ws.editors.flush();
          if (mine !== version) continue; // Input changed during the flush: send only the newest.
          const pending = api.searchNotes(request.query, request.matchCase, mine);
          const finished = pending.then(
            (notes) => { if (mine === version) receive(request, notes); },
            (error: unknown) => { if (mine === version) failed(request, error); },
          );
          await new Promise<void>((resolve) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              if (wake === finish) wake = null;
              resolve();
            };
            wake = finish;
            void finished.finally(finish);
          });
        } catch (error) {
          if (mine === version) failed(request, error);
        }
      }
    } finally {
      pumping = false;
      if (latest) void pump();
    }
  }
  return {
    read(request: SearchRequest) {
      version = issueSearchRequest();
      latest = request;
      const poke = wake;
      wake = null;
      poke?.();
      void pump();
    },
    cancel() {
      version = issueSearchRequest();
      latest = null;
      const poke = wake;
      wake = null;
      poke?.();
    },
  };
}
