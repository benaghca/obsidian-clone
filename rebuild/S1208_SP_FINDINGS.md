# S1208 SP findings: seventh real-app day

This day ran on merged main 3f02350f, using the real Tauri app: a debug binary that loads this worktree's Vite server on :1460.

- **Where it ran:** a private headless sway (`WLR_BACKENDS=headless`, with its own socket under /tmp/grove-s1208-sp-run). All input was real pointer and keyboard events sent through a virtual pointer and keyboard on that socket.
- **Home folder:** the app ran with `HOME=/tmp/grove-s1208-sp-home`. The print dialog's `~/<note>.pdf` therefore stayed in scratch.
- **Vaults:**
  - The day vault came from `node scripts/sb-day-vault.mjs /tmp/grove-s1208-sp-vault 2026-12-12` (297 files). A pristine copy was kept for diffs.
  - Two scratch vaults, `/tmp/grove-s1208-sp-vault2` and `-vault3`, covered Create and switching.
- **Screenshots:** /tmp/grove-s1208-sp-shots/d01–d71.

Findings are ranked: crashes, then data loss, then broken daily flows, then rough spots. **There were no crashes and no data loss.**

At the end of the day I diffed the vault against the pristine copy. Every changed line was one of these:
- a link that the two renames updated (Bird calls → Bird calls at dawn, Ada Park → Ada Park-Lee)
- one of my own edits
- the canvas, rewritten in Obsidian's one-node-per-line JSON with my one card edit

The note deleted with "Delete current file" went to `.trash/Inbox/`, as the vault's `promptDelete: false` asks.

## Fixed in this round

| # | Kind | What | Fix | Test |
|---|------|------|-----|------|
| 1 | Broken daily flow (Export to PDF) | Export to PDF added a blank last page. `Notes/Git internals.md` printed on 2 pages, and page 2 was empty. The cause: Reading view is a read-only CodeMirror, and `.cm-content` keeps its scroll-past-end bottom padding (`50vh`) in print. Obsidian prints only the note. | One print rule in `src/styles/base.css`: `.is-printing .print-target .cm-content { padding-bottom: 0 }`. | `scripts/test-s1208-sp.mjs` part 3 holds Export's print state, prints with Chromium (`Page.printToPDF`) and counts pages. A note filling about two thirds of a page must print on 1 page, and the print state must clear afterwards. |
| 2 | Broken daily flow (Quick switcher) | The quick switcher's recent files were forgotten on restart. After a quit and reopen, Ctrl+O with nothing typed listed only the 1–2 notes the restart had painted, not the day's recent notes. Obsidian keeps `lastOpenFiles` in its workspace and lists them after a restart. | The saved workspace (`SavedWorkspace` in `src/savedLayout.ts`) gets `recent`: the newest 50, most recent first. `Workspace.restoreLayout` puts them back in their saved order, even when no tab comes back, and painting the restored panes doesn't reorder them. Older layouts without the field still load. | `scripts/test-s1208-sp.mjs` part 1 opens three notes with Ctrl+O, reloads the page, and presses Ctrl+O. The two non-active notes must be listed, most recent first. |
| 3 | Rough spot that breaks a flow (Manage vaults) | A refused path closed the prompt. "Create new vault..." with a missing parent showed a notice and closed the prompt, so the whole path had to be typed again. The same happened for a refused Open. Obsidian keeps its dialog open with the error. | `src/shell/vaultSwitcher.ts`: when the backend refuses the path, the folder prompt opens again with that path and the reason under it, in its existing `problem` line. No notice is shown for that refusal. A browsed path stays exact until edited. Other failures still give the notice. | `scripts/test-s1208-sp.mjs` part 2: Create on the current vault's own path asks again with the path and "Could not create vault: already exists: …", with no notice. Typing ` two` clears the reason, and Enter creates and opens the vault. `scripts/test-s1208-si.mjs` was updated in its two places that expected the notice (see NOTES). |

All three were re-checked in the real app:
- **PDF:** `pdfinfo` shows 1 page instead of 2. The page holds the whole note (d70), and the app returned to the dark theme and editing mode (d71).
- **Recents:** quit and relaunch, then Ctrl+O lists Compost, Sourdough, Bayes rule in that order (d66–d68).
- **Manage vaults:** a refused Create asks again with the reason (d61). Fixing the path in place and pressing Enter created and opened vault3 (d62–d63).

## Not fixed: steps for another builder

4. **Renaming a note leaves canvas file cards on the old path** (overlap with open round SK; not fixed here).
   Steps:
   1. Rename `Notes/Grove launch.md` to `Grove launch v2` (inline title) or `People/Ada Park.md` to `Ada Park-Lee`.
   2. Open `Notes/Week board.canvas`, or read the file.

   The file cards still say `Notes/Grove launch.md` and `People/Ada Park.md`, and the board shows "File not found: Notes/Grove launch.md" (d73). Obsidian updates canvas file references on rename. This is already fixed on rebuild/s1208-sk ("board file cards follow a move"), which is not yet on main.
5. **Typing `|` or `#` while the `[[` menu is open keeps the partial text** (overlaps the SN link-menu work).
   Steps:
   1. In a note, type `[[Bayes` so that "Bayes rule" is highlighted.
   2. Type `|odds]]`.

   The result is `[[Bayes|odds]]`, which is unresolved. As far as I know, Obsidian completes the highlighted suggestion before the `|` or `#`. Check Obsidian, then fix it in `src/editor/wikilinkComplete.ts`.
6. **Base table columns start narrow and cut headers off** (rough spot). In `Projects.base` (table view), "Conference…" and similar cells are cut off with plenty of free width to the right. The widths come from `src/bases/columns.ts columnWidth`, which was tuned in earlier Bases rounds, so it is left alone here. Compare with Obsidian's default widths before changing it.
7. **A row added by Enter in a table's last cell is padded wider than the other rows** (cosmetic, source only).
   Steps:
   1. In `Notes/Compost.md`'s table, Enter in the last cell, then type `Extra`, Tab, `more text`.
   2. Look at the source.

   The new row's last cell is 9 spaces wider than the column. The table renders fine.
8. **Paging in Reading view pops a hover preview** (minor). With the pointer resting over the note, PageDown scrolls a link under the still pointer and its page preview opens. Obsidian may do the same; check before changing it.
9. **Search sort "File name (A to Z)" is not natural** (minor). "Idea 103" sorts before "Idea 43". Obsidian's file explorer sorts naturally; check what its search sort does.

## Checked and fine

- **Links in tables:**
  - A click opens the note, and Ctrl+Alt+Left comes back.
  - `[[` completion in a cell writes `[[Sourdough]]`. An alias `|` in a cell is written `\|`.
  - Tab moves between cells, and Enter in the last cell adds a row.
- **Reading view:**
  - PageDown pages.
  - A tab switch keeps the position.
  - PageDown then Ctrl+E mid-glide lands in the right place.
- **Search:** global search (170 results). Escape keeps the query, and a click on a result opens it with the match marked.
- **Backlinks:** Backlinks for `Projects.base` and for `Notes/Week board.canvas` show "No backlinks found.", which is correct (nothing links to either).
- **Manage vaults:**
  - A missing parent is refused with the backend's reason.
  - Create and Open work.
  - Switching back restores the tabs.
  - Quit and reopen restore the layout.
- **Export to PDF:**
  - The dialog offers `<note>.pdf`, and the PDF title is "Note - vault - Grove".
  - Cancel restores the theme.
- **Canvas:** a text-card edit is saved in Obsidian's format.
- **File recovery:** snapshots, diff, Copy and Restore work.
- **Typing then an immediate quit** keeps the text.
- **Renames:**
  - An inline-title rename updated links in 16 files.
  - A title with `: /` is refused, as in Obsidian.
- **Bases board:** a drag to "done" wrote `status: done`.
- **Templates:** Insert template merges front matter.
- **Bookmarks:** a bookmark is written to `.obsidian/bookmarks.json` in Obsidian's format.
- **Delete current file:** the note moves to `.trash`, and its tab becomes an empty tab.
- **Panes and tabs:**
  - Split right works, and dragging a tab into the other pane works.
  - The graph view opens in the pane.
- **Menus:** every menu used (file, vault, command palette, quick switcher) opened at once, with no animation.

## Not covered

- **Windows-only paths:** these can't be reached on Linux beyond what SI's tests cover.
- **Areas of open rounds:** date properties (RY), Backlinks for a canvas beyond the empty case (SO) and the cross-window canvas saves (SK) were only glanced at, not worked through.
