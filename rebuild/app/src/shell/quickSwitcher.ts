// Ctrl+O quick switcher: the shared prompt with notes as items (fuzzy
// matches with bolded letters, recent notes first for an empty query).

import { noteName, parentDir } from "../paths";
import { whereFromEvent } from "../tabs";
import type { Workspace } from "../workspace";
import { perWorkspace } from "../memo";
import { h } from "./dom";
import { icon } from "./icons";
import { altKey, modKey } from "./keys";
import { openPrompt, suggestionText } from "./prompt";
import { propertyIndex } from "./propertyIndex";
import { type SwitcherItem, switcherItems } from "./switcherItems";

/** Notes, then every other file (canvases, bases, images). An empty query still lists recents only. */
function switcherNotes(ws: Workspace) {
  const notes = ws.vault.includedNotes();
  const seen = new Set(notes.map((note) => note.path));
  const rest = ws.vault.files.filter((file) => !file.is_dir && !seen.has(file.path) && !ws.vault.isExcluded(file.path))
    .map((file) => ({ name: noteName(file.path), path: file.path }));
  return [...notes, ...rest];
}

/** Names that notes link to and no file has, once each: notes to be made (not pictures and the like, nor "../" paths). */
export function missingNotes(unresolved: Record<string, string[]> | undefined, exists: (name: string) => boolean): string[] {
  const names = new Map<string, string>();
  for (const target of Object.values(unresolved ?? {}).flat()) {
    const name = target.replace(/\.md$/i, "");
    if (/^\.{0,2}\//.test(name) || NOT_A_NOTE.test(name) || names.has(name.toLowerCase()) || exists(name)) continue;
    names.set(name.toLowerCase(), name);
  }
  return [...names.values()];
}
const NOT_A_NOTE = /\.(?:canvas|base|excalidraw|pdf|png|jpe?g|gif|webp|svg|bmp|avif|ico|mp3|wav|m4a|ogg|3gp|flac|mp4|webm|ogv|mov|mkv)$/i;

/** The aliases as last read. The switcher opens with these at once and takes the current ones when they arrive. */
const knownAliases = perWorkspace(() => ({ list: [] as { path: string; alias: string }[] }));

// Enter opens in the tab, Ctrl/Cmd+Enter in a new tab, Ctrl/Cmd+Alt+Enter
// to the right, as in Obsidian (a click works the same with the modifiers).
export function openQuickSwitcher(ws: Workspace) {
  const aliases = knownAliases(ws);
  const loading = propertyIndex(ws).aliases().then((list) => { aliases.list = list; }, (err) => console.warn("Could not read the aliases", err));
  const missing = missingNotes(ws.vault.links.unresolved, (name) => ws.vault.linkExists(name, null));
  openPrompt<SwitcherItem>({
    loading,
    same: (a, b) => a.path === b.path && a.name === b.name,
    // Aliases change neither the recent notes nor a file name typed whole, which comes before them.
    settled: (first, query) => !query.trim() || (!!first.path && !first.alias && first.name.toLowerCase() === query.trim().toLowerCase()),
    placeholder: "Find or create a note...",
    emptyText: "No notes found.",
    instructions: [
      ["↑↓", "to navigate"],
      ["tab", "to complete"],
      ["↵", "to open"],
      [`${modKey} ↵`, "to open in new tab"],
      [`${modKey} ${altKey} ↵`, "to open to the right"],
      ["shift ↵", "to create"],
      ["esc", "to dismiss"],
    ],
    items: (query) => switcherItems(query, switcherNotes(ws), ws.recent, ws.active.path, aliases.list, missing),
    render(item, row) {
      // An alias shows the note it names; any other row its folder.
      suggestionText(row, item.name, item.indices, !item.path ? "" : item.alias ? item.path.replace(/\.md$/i, "") : parentDir(item.path), item.folderIndices);
      if (item.alias) row.append(h("div", { class: "suggestion-aux", "aria-label": "Alias" }, icon("forward", 16)));
      if (item.missing) row.append(h("div", { class: "suggestion-aux", "aria-label": "Not created yet" }, icon("file-plus", 16)));
      else if (item.path === null) row.append(h("div", { class: "suggestion-aux" }, h("span", { class: "suggestion-action" }, "Enter to create")));
    },
    choose(item, e) {
      const where = whereFromEvent(e);
      if (item.path) void ws.open(item.path, { where });
      // Chosen before the aliases were read (a click): a note already called this is opened, not made again.
      else void loading.then(() => {
        const named = aliases.list.find((a) => a.alias.toLowerCase() === item.name.toLowerCase());
        return named ? ws.open(named.path, { where }) : ws.openLink(item.name, where);
      });
    },
    onKey(e, selected, query, close, setQuery) {
      if (e.key === "Tab" && !e.shiftKey) {
        if (selected) setQuery(selected.name, item => item.path === selected.path);
        return true;
      }
      if (e.key !== "Enter" || !e.shiftKey || !query.trim()) return false;
      close(false);
      void ws.openLink(query.trim(), whereFromEvent(e));
      return true;
    },
  });
}
