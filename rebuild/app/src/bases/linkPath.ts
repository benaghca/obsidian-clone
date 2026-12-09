import { markdownURL } from "../links/internal";
import { fileName, isNoteFile, parentDir } from "../paths";

/** A link target as the vault resolver reads it: Markdown escapes removed, percent escapes decoded once. */
function decoded(name: string): string {
  const text = markdownURL(name.trim());
  try {
    return /%[0-9a-f]{2}/i.test(text) ? decodeURIComponent(text) : text;
  } catch {
    return text;
  }
}

/** "a/b" + "../c/./d" as "a/c/d"; null when it climbs out of the vault. */
function joinRelative(dir: string, rel: string): string | null {
  const out = dir ? dir.split("/") : [];
  for (const part of rel.split("/")) {
    if (!part || part === ".") continue;
    if (part !== "..") out.push(part);
    else if (!out.pop()) return null;
  }
  return out.join("/");
}

// Folders the vault never writes into (src-tauri/src/fsutil.rs SKIP_DIRS and CONFIG_DIR).
const HIDDEN = new Set([".grove", ".obsidian", ".git", ".trash", ".cinder"]);

/**
 * Whether the vault's backend accepts `path` for a new file: the rules of `normalize_rel`
 * (src-tauri/src/fsutil.rs). No leading slash, backslash, NUL or colon; no empty, "." or ".." part;
 * no hidden vault folder or temp mark.
 */
export function validNewPath(path: string): boolean {
  if (!path || path.startsWith("/") || /[\\\0:]/.test(path)) return false;
  return path.split("/").every((part) => part && part !== "." && part !== ".." && !HIDDEN.has(part) && !part.includes(".grove-tmp"));
}

/**
 * The path for the note a missing link names, or null when there is none to make. The target is read
 * the way the resolver reads it (decoded once), and a path with "." or ".." parts is joined onto the row
 * note's folder and normalised, as the resolver does when it looks for it, so the link finds the note
 * afterwards. A bare name goes to `newNoteFolder`, anything else as written from the vault folder. A
 * path out of the vault, one with an empty part (a leading, doubled or trailing slash) or no file name,
 * or one the backend would refuse, is null.
 */
export function newNotePath(name: string, from: string, newNoteFolder = ""): string | null {
  let file = decoded(name);
  if (isNoteFile(file)) file = file.slice(0, -3);
  else if (fileName(file).toLowerCase() === ".md") return null;
  // Before any joining drops them: a leading, doubled or trailing slash, and a last part that names no
  // file. Checked after the ".md" is off, so "..md" (the stem ".") is refused too.
  const parts = file.split("/");
  if (parts.some((part) => !part) || [".", ".."].includes(parts[parts.length - 1])) return null;
  if (file.split("/").some((part) => part === "." || part === "..")) {
    const joined = joinRelative(parentDir(from), file);
    if (!joined) return null;
    file = joined;
  } else if (!file.includes("/") && newNoteFolder) file = `${newNoteFolder}/${file}`;
  const path = `${file}.md`;
  return fileName(file) && validNewPath(path) ? path : null;
}
