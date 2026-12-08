# S1208 OB: open an Obsidian vault and it just works

Branch rebuild/s1208-ob (from main 180a5b8, brief 7a670ec). Builder: Claude.

## What changed

Before, Grove kept every setting in `.grove/` and read `.obsidian/` once: on the first open of a vault with no `.grove` settings, it copied 7 keys (daily-note folder, format and template; template folder and formats; attachment folder; new-note location and folder) into `.grove`. After that, Obsidian (or Obsidian Sync) could change anything and Grove never saw it, and nothing Grove changed reached Obsidian. Everything else (link style, readable line length, spellcheck, view mode, theme, accent, font size, core plugins, hotkeys, bookmarks, graph, property types, …) stayed at Grove's defaults. Bookmarks lived in the webview's localStorage.

Now, in a vault with an `.obsidian/` folder:

- **Obsidian's files are the source of truth for the settings Obsidian has.** Every vault open reads 12 allowlisted `.obsidian` files alongside `.grove` (all reads in parallel). The mapping is in `src/settings/obsidian.ts`: shared keys per file, Grove-only keys, the theme names (`dark`/`light`/`system` ↔ `obsidian`/`moonstone`/`system`) and both forms of `core-plugins.json` (the map, and the older list of enabled ids).
- **A change made in Grove is written back into Obsidian's file, key by key.** The store keeps each pending change as an edit (a key and its value, or a bookmark add/remove/move). Each attempt reads the file, merges the edits onto it (`src/settings/obsidianWrite.ts`) and asks the backend to replace it only if it still holds the text just read; otherwise it reads and merges again. Unknown keys keep their values and order; the file is written in Obsidian's layout (two-space JSON, keeping its trailing newline or lack of one).
- **Grove never rewrites a file it didn't change, or one it can't merge into safely.** Opening a vault writes nothing. Setting a value the file already holds writes nothing; a compact file keeps its bytes. A file that can't be read, is empty, isn't valid JSON, isn't an object or list, holds the wrong container (`types.json` `types`, `bookmarks.json` `items`) or holds data a rewrite would alter (an integer JavaScript rounds, keys JavaScript reorders, a repeated key) is never written. The change applies in Grove, stays pending and is retried; a notice says so once.
- **Grove-only settings stay in `.grove/`:** web embeds, math shortcuts, HTML paste conversion (`autoConvertHTML`: Obsidian's key for it isn't confirmed from a file Obsidian wrote, so Grove doesn't write a guessed key), calendar week start, zoom level, the local graph, file-recovery interval and retention. In an Obsidian vault, a stale `.grove` copy of one of Obsidian's keys (from the old one-time import) is ignored, and dropped the next time that `.grove` file is written.
- **Bookmarks** live in `bookmarks.json` in Obsidian's form (`{"items":[{"type":"file","ctime":…,"path":…}]}`): `.obsidian/bookmarks.json` in an Obsidian vault, `.grove/bookmarks.json` otherwise. Grove lists file and folder bookmarks, including those inside groups. Groups, searches and heading bookmarks are kept as they are. An add, remove or rename is replayed onto the file as it is at write time. Bookmarks that the old build kept in localStorage are carried over; the old list is deleted only once the file on disk holds every one of them.
- **Backend:** `read_config` and `write_config` take `obsidian/<name>` for an allowlist of 12 files (`fsutil::OBSIDIAN_FILES`), through `config_io.rs`. The `.obsidian` folder must already exist; it is never created, and a vault without one gets the `no-obsidian-folder` error, which the front end reads as "not an Obsidian vault" (any other failure is an error, not "no folder"). Every read and write opens the vault folder, then the settings folder and file relative to it without following links, so a link is refused wherever it points, in `.grove` and `.obsidian` alike. An `obsidian/` write must carry `base`, the text it was merged onto, and is refused with `config-changed-on-disk` when the file no longer holds it or can't be read. `workspace.json`, plugins, themes and snippets can't be named. File recovery's on/off switch follows `.obsidian/core-plugins.json` (either form) in an Obsidian vault, read through the same no-link path. `read_foreign_config` is now Cinder-only.
- **The one-time Obsidian import is gone** (live reading replaces it). The Cinder import stays, and runs only for vaults without `.obsidian`.
- **Settings → General** now says where an Obsidian vault's settings are saved.
- **Bug fixed:** Ctrl+N and the file explorer's New note button passed `""` as the folder, so new notes always landed at the vault root and ignored "Default location for new notes" (Obsidian's `newFileLocation: "folder"`). They now use the setting. The real-click test caught it: on the old code it got `Untitled.md` instead of `Inbox/Untitled.md`.

Daily notes: the ribbon button, the `daily-notes` command and any hotkey from the vault's `.obsidian/hotkeys.json` (Grove's command ids are Obsidian's) open today's note in Obsidian's folder and format, with the template filled. This already worked once the settings were there. What was missing was reading the settings and the hotkey.

## Audit: what Grove reads from `.obsidian/`

"Before" is main 180a5b8. "Imported once" means the key was copied into `.grove` on the first open of a vault with no `.grove` settings, and never read again. "Live" means it is read on every open, and a change made in Grove is written back into the same key.

| Setting | Obsidian file / key | Grove before | Grove after |
|---|---|---|---|
| Default location for new notes | app.json `newFileLocation`, `newFileFolderPath` | imported once; Ctrl+N / New note ignored it (bug) | live; New note honours it |
| Attachment folder | app.json `attachmentFolderPath` | imported once | live |
| Link style | app.json `useMarkdownLinks`, `newLinkFormat` | not read (wikilinks, shortest) | live |
| Update links on rename | app.json `alwaysUpdateLinks` | not read | live |
| Confirm file deletion | app.json `promptDelete` | not read | live |
| Deleted files | app.json `trashOption` | not read | live for `local`/`none`; Obsidian's `system` falls back to `.trash` (gap) |
| Excluded files | app.json `userIgnoreFilters` | not read | live |
| Readable line length | app.json `readableLineLength` | not read | live |
| Spellcheck | app.json `spellcheck` | not read | live |
| Default view for new tabs | app.json `defaultViewMode`, `livePreview` | not read | live |
| Inline title, properties in document | app.json `showInlineTitle`, `propertiesInDocument` | not read | live |
| Line numbers, folding | app.json `showLineNumber`, `foldHeading`, `foldIndent` | not read | live |
| Auto-pair, lists, indentation | app.json `autoPairBrackets`, `autoPairMarkdown`, `smartIndentList`, `useTab`, `tabSize` | not read | live |
| Auto convert HTML | app.json (key name unconfirmed) | not read | `.grove` (Grove-only until Obsidian's key is confirmed from a file Obsidian wrote; app.json is never given a guessed key) |
| Vim mode, PDF export, other app.json keys | app.json `vimMode`, `pdfExportSettings`, … | not read | not used; values and order kept on write-back (a file whose data a rewrite would alter is refused) |
| Base color scheme | appearance.json `theme` (`obsidian`/`moonstone`/`system`) | not read | live, mapped to dark/light/system |
| Accent color | appearance.json `accentColor` | not read | live |
| Font size | appearance.json `baseFontSize` | not read | live |
| Fonts | appearance.json `interfaceFontFamily`, `textFontFamily`, `monospaceFontFamily` | not read | live for a single family name; a comma list falls back to the default (gap) |
| Ribbon, tab title bar | appearance.json `showRibbon`, `showViewHeader` | not read | live |
| CSS theme, snippets | appearance.json `cssTheme`, `enabledCssSnippets` | not read | not supported; kept on write-back |
| Zoom | (not in appearance.json) | `.grove` | `.grove` (Grove-only) |
| Core plugins on/off | core-plugins.json (map, or older list of ids) | not read | live, both forms; written back in the file's own form |
| File recovery on/off | core-plugins.json `file-recovery` | `.grove/core-plugins.json` (backend too) | `.obsidian/core-plugins.json` (front end and backend) |
| File recovery interval / retention | — (Obsidian keeps snapshots in its own app storage) | `.grove` | `.grove` (Grove-only) |
| File recovery plugin options | .obsidian/file-recovery.json (Obsidian's own options for the plugin) | not read | not read, never written: not on the allowlist. Grove's interval and retention are `.grove/file-recovery.json`, the same name in Grove's folder |
| Daily notes folder / format / template | daily-notes.json `folder`, `format`, `template` | imported once | live |
| Open daily note on startup | daily-notes.json `autorun` | not imported ("not imported" in the notice) | live |
| Calendar week start | — | `.grove` | `.grove` (Grove-only) |
| Templates folder, date and time formats | templates.json `folder`, `dateFormat`, `timeFormat` | imported once | live |
| Hotkeys | hotkeys.json (command id → `[{modifiers, key}]`) | not read | live; a change rewrites only that command's entry; plugin commands kept |
| Bookmarks | bookmarks.json `items` | not read (webview localStorage) | live; add, remove and rename merged; groups, searches and headings kept |
| Graph view settings | graph.json (filters, groups, display, forces) | not read | live; the local graph stays in `.grove` |
| Backlinks in document | backlink.json `backlinkInDocument` | not read | live |
| Note composer | note-composer.json `askBeforeMerging` | not read | live; `replacementText` etc. kept |
| Canvas snapping | canvas.json `snapToGrid`, `snapToObjects` | not read | live; other canvas keys kept |
| Property types | types.json `types` | not read | live; one name set or cleared at a time |
| Workspace / layout | workspace.json, workspace-mobile.json | not read | not read, never written (Grove keeps its own layout) |
| Page preview | page-preview.json | not read | not read (gap: Grove's hover preview has no per-source Ctrl setting) |
| Community plugins, themes, snippets | community-plugins.json, plugins/, themes/, snippets/ | not read | not read; the backend cannot name them |

## Review r1 fixes (after 4832a2e)

The independent review failed the round. What changed for each finding:

- **B1, a file unreadable at save time.** The pre-save read is now required: if it fails, nothing is written and the change stays pending (retried with backoff). The backend checks again: an `.obsidian` write names its base text and is refused if the file can't be read or differs. Tests: `config_io::a_file_that_became_unreadable_is_never_replaced` (a real file turned to invalid UTF-8 between open and save) and the store test "a file that becomes unreadable between open and save…".
- **B2, a writer between read and write, and recovery.** The write is now conditional in the backend (compare the current bytes to `base`, then an atomic replace in the same folder handle); on a mismatch the front end reads and merges again (up to 4 tries, then retries later). Pending Obsidian changes are edits, not file text, everywhere: in the store, in the vault-switch handoff (`vaultWrite.ts`: `writeVaultObsidian`, `pendingObsidianEdits`; edits queued later go after older ones) and in the recovery record, which is replayed through the same read-merge-conditional-write. A page that opens the vault with edits still handed off shows them merged over the file. Tests: Sync changing another key right after Grove's read; Sync leaving half a file after the read; a vault switch whose edits are replayed onto a file Sync changed meanwhile; handed-off edits meeting a broken file stay queued and land once it is fixed.
- **B3, broken files that do parse.** Only a missing file starts empty. An empty or whitespace file, `types.json` with a non-object `types`, and `bookmarks.json` with a non-array `items` are refused. Test: "an existing file that is empty, or holds the wrong kind of container…".
- **B4, bookmark migration.** The old localStorage list is kept until `settings.whenSaved("bookmarks.json")` confirms the file on disk holds the bookmarks (not when they are only queued, handed off or refused). On the next open it is deleted only if the file read from disk (`bookmarksOnDisk`, not the view with handed-off edits) holds every one. Test: "whenSaved waits until the change is on disk: not while the file is refused".
- **B5, test matrix.** New store test "every shared key": for each of the 80+ shared keys of app, appearance, core-plugins, daily-notes, templates, backlink, graph, note-composer and canvas (fonts and every editor key included), a fixture in Obsidian's form is read, a new value is written back, and an unknown key in the file keeps its value and first place. The real-click script now also checks: a hover-only control (an inactive tab's close button is at opacity 0, shows on hover, and closes the tab); a real pointer drag of the bookmarked note onto a folder (the folder lights up, the file moves, the bookmark follows in bookmarks.json); and the file menu is up in the same frame as the right-click (measured from the `contextmenu` event to the menu's insertion: 1.1 ms and 0.6 ms, opacity 1, no animations, no polling).
- **S1, symlinks and anchoring.** `config_io.rs` replaces `fsutil::config_file`: folder and file are opened by descriptor without following links (reusing history.rs's `Dir`), the temp is created and renamed inside that same folder handle, and a link is refused in either folder whether it points in or out of the vault. File recovery's policy reads through it, so both follow one rule. A missing `.obsidian` (ENOENT) is the only "not an Obsidian vault"; a file in its place, a link or an I/O error is an error. Grove's dead temps at the top of `.obsidian` are swept on open; its plugin folders are not touched. Test: `config_io::links_are_refused_in_either_folder_wherever_they_point`, `a_missing_obsidian_folder_is_named_and_never_made`.
- **S2, unknown data on a changed file.** A changed file is written only if re-reading and rewriting it keeps every value and key order (an integer beyond 2^53 that JavaScript rounds, an array-index key JavaScript moves first, a repeated key, or an out-of-range number are refused with a notice). The claims above now say "values and order kept", not byte-for-byte, for changed files. Untouched files and no-op changes do keep their bytes.
- **S3, unverified key.** `autoConvertHTML` is Grove-only: not read from, or written to, Obsidian's app.json. The canvas snap keys stay shared (seen in `round25-shots/obsidian-details.txt`).
- **S4, rename with alwaysUpdateLinks.** The click test renames `Projects/Grove.md` to `Grove app` from its file menu: `[[Grove]]` in `Inbox/Welcome.md` becomes `[[Grove app]]` with no "Update links?" dialog, and the bookmark inside Obsidian's group follows.
- **S5, fixture dirs.** The click test makes its own `mkdtemp('/tmp/grove-s1208-ob-')` folder and removes only that.
- **Nit.** fsutil's `.grove` comment and store.ts's adopt comment are corrected; `file-recovery.json` has its own audit row.
- Also: `write_dispatch.rs` passes the new `base` argument, and `test-bases-search.mjs`'s `writeConfig` wrapper passes extra arguments through.

## Before / after (same Obsidian vault, headless Chromium, mock backend)

`/tmp/grove-s1208-ob-before/measure.mjs`, run against main's app tree and this branch. The vault has 18 non-default Obsidian settings across app.json, appearance.json, core-plugins.json, daily-notes.json and templates.json, plus a hotkey.

| | before (180a5b8) | after |
|---|---|---|
| Obsidian settings in use after the first open | 6 / 18 | 18 / 18 |
| Daily-note hotkey from hotkeys.json | not loaded | loaded (Alt+D works) |
| `settings.load()` median / max (30 runs) | 0.2 / 0.4 ms | 0.4 / 0.6 ms |
| Ribbon click → today's daily note shown | 94–102 ms | 94–98 ms |
| New note with `newFileLocation: folder` | vault root (bug) | the folder |

The extra load cost is 12 more parallel reads at vault open (each one small JSON file). Nothing runs while typing, and note switching is unchanged.

## Tests

- `src/settings/obsidianStore.test.ts` (new, 24 tests, store end to end with a fake disk whose writes, like the backend's, land only on the text they were merged onto). The 9 added for review r1 are listed in "Review r1 fixes" above (every shared key read and written back; empty and wrong-container files; data a rewrite would alter; unreadable between open and save; a writer between read and write; vault-switch handoff of edits; handed-off edits meeting a broken file; whenSaved). The first 15:
  - every shared setting is read from `.obsidian` (app, appearance, core plugins, daily notes, templates, hotkeys, bookmarks, graph, backlink, note composer, canvas, types);
  - dark and system themes, and the list form of core-plugins.json;
  - an empty `.obsidian` folder gives the defaults and nothing is written;
  - a change is merged into Obsidian's file with unknown keys and key order kept, every other file byte-identical, and nothing in `.grove`;
  - theme names are written in Obsidian's, and HTML paste stays in `.grove`;
  - a change Obsidian Sync made after Grove opened the vault survives the merge;
  - Grove-only keys go to `.grove`;
  - a stale `.grove` copy of a shared key gives way to Obsidian's;
  - setting a value the file already holds writes nothing, and a compact file keeps its bytes;
  - a broken file is never overwritten, a notice says so once, the change stays pending and lands once the file is fixed;
  - core plugins flip in either form;
  - hotkeys set or reset;
  - property types;
  - bookmarks add, remove and move, with groups, searches and headings kept;
  - graph settings, with the local graph in `.grove`;
  - a vault without `.obsidian` keeps everything in `.grove` and never writes `.obsidian`.
- `src/settings/importSettings.test.ts`: an Obsidian vault imports nothing, even with Cinder's settings beside it; Cinder-only cases kept. `src/settings/foreign.test.ts`: the Obsidian import cases are removed with the code.
- `src/mock/backend.test.ts`: `obsidian/<name>` reads and writes only the allowlist, only when the folder exists, never creates it, and (as the backend) writes only onto the base text named.
- Rust:
  - `config_io` (new, replaces fsutil's two `.obsidian` tests): names reach `.grove` or the allowlist only; a missing `.obsidian` is named and never made (a file in its place is an error); a write lands only on its base text, keeping permissions and leaving no temp; a file turned to invalid UTF-8 is never replaced; links refused in either folder wherever they point;
  - `fsutil::sweep_skips_cinder_and_still_cleans_grove` now also sweeps Grove's dead temps at the top of `.obsidian`, never in its plugin folders;
  - `vault::obsidian_settings_write_back_in_place_and_nothing_else_changes` (unknown keys kept, workspace.json and plugins untouched, no `.grove` created, refused names write nothing);
  - `history::policy_follows_obsidian_core_plugins_in_either_form`;
  - the existing foreign-config tests updated.
- `scripts/test-obsidian-vault.mjs` (new, in `npm test`, 32 checks): the real-click test. It writes two fixture vaults from Obsidian's documented formats into its own `mkdtemp` folder `/tmp/grove-s1208-ob-XXXXXX` (removed at the end) and loads them into the mock (notes as notes, `.obsidian` as the mock's `.obsidian` folder). The test then:
  - **Vault A** (daily notes in `10 - Timestamps` from a template, new notes in Inbox, attachments in `00 - System/Attachments`, dark theme, Alt+D hotkey):
    - checks that opening the vault writes nothing;
    - clicks the ribbon's daily-note button: `10 - Timestamps/<today>.md` opens with the template filled;
    - presses Alt+D: the same note opens, no duplicate;
    - clicks the explorer's New note button: `Inbox/Untitled.md`;
    - types a line with real key events;
    - pastes an image with Ctrl+V: the file lands at `00 - System/Attachments/Pasted image <stamp>.png`, embedded as `![[…]]`;
    - opens Settings with Ctrl+, and clicks Editor → Readable line length: app.json is rewritten with only that key changed, `vimMode` and `pdfExportSettings` kept;
    - right-clicks the new note: the menu is up in the same frame (≈1 ms after `contextmenu`, opacity 1, no animation); Bookmark: bookmarks.json gains the item, with Obsidian's group and search kept;
    - hovers an inactive tab: its close button goes from opacity 0 to 1, and clicking it closes that tab only;
    - drags the bookmarked note onto Projects with real pointer events: the folder lights up, the note moves, and its bookmark's path follows in bookmarks.json;
    - right-clicks `Projects/Grove.md` → Rename..., types "Grove app", Enter: `[[Grove]]` in Inbox/Welcome.md becomes `[[Grove app]]` with no dialog (app.json's `alwaysUpdateLinks`), and the grouped bookmark follows;
    - checks that every other `.obsidian` file (workspace.json, core-plugins.json, hotkeys.json, …) is byte-identical and that `.grove` holds no copy.
  - **Vault B** (Inbox, Daily, People, Notes, Templates, Attachments; Markdown links with relative paths; core-plugins.json in list form with the graph off):
    - checks that the graph and its ribbon button are off;
    - opens the daily note: `Daily/DD-MM-YYYY.md` from `Templates/Daily`;
    - creates a new note: it lands in Inbox;
    - pastes an image: it lands in Attachments, embedded as `![](../Attachments/Pasted%20image%20….png)`;
    - turns Graph view on in Settings → Core plugins: `graph` is appended to the list form;
    - checks that the other files are byte-identical.
- Regression: the New note bug fails `test-obsidian-vault.mjs` on the old code (state dump: active `Untitled.md`, `newFileLocation: "folder"`).

## Checks (all through gheavy, one at a time)

After the review r1 fixes:

- tsc --noEmit: pass.
- cargo test --offline (CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-ob): 315 passed, 0 failed, 7 ignored.
- vitest: 134 files, 2039 tests pass.
- test-obsidian-vault.mjs: 32 checks pass (ribbon to today's daily note 139 ms under load).
- The browser scripts nearest the change, one after another: test-settings-import, test-daily-notes, test-paste, test-ribbon, test-explorer-drag, test-template-create, test-calendar and test-r2-s1-reload pass. test-bases-search failed its latency check once (93 ms max keystroke to paint, limit 50 ms) with the machine's load average above 20 from other jobs, and passed on the rerun at load 0.6 (16.5 ms max). Its only change here is that its `writeConfig` spy passes the new argument through.
- The full `npm test` chain was not rerun for r1. In round 1 it ran once: everything passed except test-r27a and test-r27g, which fail the same way on main's tree (Chromium 158 reports `justify-content: flex-end` as `flow-end`); this branch changes no stylesheet.
- No tracked screenshots or fixtures were rewritten by these runs (worktree clean apart from the commit).

## Net line change

From main 180a5b8, not counting the brief and these notes: 25 files, +2310 / −409 (about +1900 net). About 930 lines are the two new tests (obsidianStore.test.ts 553, test-obsidian-vault.mjs 373); config_io.rs is 274 with its tests, obsidian.ts 270 and obsidianWrite.ts 42. The Obsidian import code and its tests are removed (foreign.ts and foreign.test.ts −128 net), and fsutil's path-based `config_file` is gone. Review r1 alone (4832a2e → now): +1126 / −316 across 17 files, the notes included.

## Known gaps

- Grove reads `.obsidian` when the vault opens. A change Obsidian Sync makes while Grove is open shows up at the next open; the watcher still ignores `.obsidian`. A write-back from Grove merges onto the file as it is at that moment and lands only if it is unchanged since that read, so Sync's change is not lost. Between the backend's compare and its rename there is still a window of microseconds in which another process's write would be replaced; no file lock is shared with Obsidian.
- A pending change that meets a broken `.obsidian` file applies in Grove and is retried while the vault is open. If Grove closes first, the change is lost unless a vault switch handed it off (then it is kept and replayed).
- `trashOption: "system"` (Obsidian's default) has no system-trash equivalent in Grove, so deleted files go to `.trash` as before.
- Obsidian font settings that list several families fall back to Grove's default font. Community themes and CSS snippets are not applied.
- page-preview.json (Ctrl to hover) and workspace.json are not read.
- The real Tauri app was not run in a headless compositor this round. The backend's `.obsidian` reads and writes are covered by cargo tests on real files, and the click test runs against the mock backend.
- Obsidian's key names come from its documented formats and observed files (canvas.json's `snapToGrid`/`snapToObjects` from `round25-shots/obsidian-details.txt`). HTML paste conversion is kept in `.grove` until Obsidian's key is confirmed from a file Obsidian wrote.
