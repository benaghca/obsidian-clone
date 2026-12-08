# S1208 OB: open an Obsidian vault and it just works

Branch rebuild/s1208-ob (from main 180a5b8, brief 7a670ec). Builder: Claude.

## What changed

Before, Grove kept every setting in `.grove/` and read `.obsidian/` once: on the first open of a vault with no `.grove` settings, it copied 7 keys (daily-note folder, format and template; template folder and formats; attachment folder; new-note location and folder) into `.grove`. After that, Obsidian (or Obsidian Sync) could change anything and Grove never saw it, and nothing Grove changed reached Obsidian. Everything else (link style, readable line length, spellcheck, view mode, theme, accent, font size, core plugins, hotkeys, bookmarks, graph, property types, …) stayed at Grove's defaults. Bookmarks lived in the webview's localStorage.

Now, in a vault with an `.obsidian/` folder:

- **Obsidian's files are the source of truth for the settings Obsidian has.** Every vault open reads 12 allowlisted `.obsidian` files alongside `.grove` (all reads in parallel). The mapping is in `src/settings/obsidian.ts`: shared keys per file, Grove-only keys, two spelling differences (`autoConvertHTML` ↔ `autoConvertHtml`; theme `dark`/`light`/`system` ↔ `obsidian`/`moonstone`/`system`) and both forms of `core-plugins.json` (the map, and the older list of enabled ids).
- **A change made in Grove is written back into Obsidian's file, key by key.** The store re-reads the file from disk at write time and merges only the keys Grove changed. Unknown keys and key order are kept, in Obsidian's layout (two-space JSON, keeping the file's trailing newline or lack of one). The changes queue in the store's existing debounce/retry/vault-handoff pipeline under the name `obsidian/<file>`.
- **Grove never rewrites a file it didn't change.** Opening a vault writes nothing. Setting a value the file already holds writes nothing; a compact file keeps its bytes. A file that isn't valid JSON (or isn't an object or list) is never overwritten: the change applies until Grove closes, and a notice says so.
- **Grove-only settings stay in `.grove/`:** web embeds, math shortcuts, calendar week start, zoom level, the local graph, file-recovery interval and retention. In an Obsidian vault, a stale `.grove` copy of one of Obsidian's keys (from the old one-time import) is ignored, and dropped the next time that `.grove` file is written.
- **Bookmarks** live in `bookmarks.json` in Obsidian's form (`{"items":[{"type":"file","ctime":…,"path":…}]}`): `.obsidian/bookmarks.json` in an Obsidian vault, `.grove/bookmarks.json` otherwise. Grove lists file and folder bookmarks, including those inside groups. Groups, searches and heading bookmarks are kept as they are. An add, remove or rename is replayed onto the file as it is at write time. Bookmarks that the old build kept in localStorage are carried over once.
- **Backend:** `read_config` and `write_config` take `obsidian/<name>` for an allowlist of 12 files (`fsutil::OBSIDIAN_FILES`). The `.obsidian` folder must already exist; it is never created, and a vault without one gets the `no-obsidian-folder` error, which the front end reads as "not an Obsidian vault". Symlinked folders and files that lead out of the vault are refused, as with `.grove`. `workspace.json`, plugins, themes and snippets can't be named. File recovery's on/off switch follows `.obsidian/core-plugins.json` (either form) in an Obsidian vault. `read_foreign_config` is now Cinder-only.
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
| Auto convert HTML | app.json `autoConvertHtml` | not read | live (Grove's `autoConvertHTML`) |
| Vim mode, PDF export, other app.json keys | app.json `vimMode`, `pdfExportSettings`, … | not read | not used; kept byte-for-byte on write-back |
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

- `src/settings/obsidianStore.test.ts` (new, 15 tests, store end to end with a fake disk):
  - every shared setting is read from `.obsidian` (app, appearance, core plugins, daily notes, templates, hotkeys, bookmarks, graph, backlink, note composer, canvas, types);
  - dark and system themes, and the list form of core-plugins.json;
  - an empty `.obsidian` folder gives the defaults and nothing is written;
  - a change is merged into Obsidian's file with unknown keys and key order kept, every other file byte-identical, and nothing in `.grove`;
  - Grove's spellings and values are written in Obsidian's;
  - a change Obsidian Sync made after Grove opened the vault survives the merge;
  - Grove-only keys go to `.grove`;
  - a stale `.grove` copy of a shared key gives way to Obsidian's;
  - setting a value the file already holds writes nothing, and a compact file keeps its bytes;
  - a broken file is never overwritten, and a notice says so;
  - core plugins flip in either form;
  - hotkeys set or reset;
  - property types;
  - bookmarks add, remove and move, with groups, searches and headings kept;
  - graph settings, with the local graph in `.grove`;
  - a vault without `.obsidian` keeps everything in `.grove` and never writes `.obsidian`.
- `src/settings/importSettings.test.ts`: an Obsidian vault imports nothing, even with Cinder's settings beside it; Cinder-only cases kept. `src/settings/foreign.test.ts`: the Obsidian import cases are removed with the code.
- `src/mock/backend.test.ts`: `obsidian/<name>` reads and writes only the allowlist, only when the folder exists, and never creates it.
- Rust:
  - `fsutil::obsidian_names_reach_only_the_allowlist_and_never_make_the_folder` and `obsidian_folder_symlinked_away_is_refused`;
  - `vault::obsidian_settings_write_back_in_place_and_nothing_else_changes` (unknown keys kept, workspace.json and plugins untouched, no `.grove` created, refused names write nothing);
  - `history::policy_follows_obsidian_core_plugins_in_either_form`;
  - the existing foreign-config tests updated.
- `scripts/test-obsidian-vault.mjs` (new, in `npm test`): the real-click test. It writes two fixture vaults from Obsidian's documented formats to `/tmp/grove-s1208-ob-vault-a` and `-b` and loads them into the mock (notes as notes, `.obsidian` as the mock's `.obsidian` folder). The test then:
  - **Vault A** (daily notes in `10 - Timestamps` from a template, new notes in Inbox, attachments in `00 - System/Attachments`, dark theme, Alt+D hotkey):
    - checks that opening the vault writes nothing;
    - clicks the ribbon's daily-note button: `10 - Timestamps/<today>.md` opens with the template filled;
    - presses Alt+D: the same note opens, no duplicate;
    - clicks the explorer's New note button: `Inbox/Untitled.md`;
    - types a line with real key events;
    - pastes an image with Ctrl+V: the file lands at `00 - System/Attachments/Pasted image <stamp>.png`, embedded as `![[…]]`;
    - opens Settings with Ctrl+, and clicks Editor → Readable line length: app.json is rewritten with only that key changed, `vimMode` and `pdfExportSettings` kept;
    - right-clicks the new note → Bookmark: bookmarks.json gains the item, with Obsidian's group and search kept;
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

- tsc --noEmit: pass.
- cargo test --offline (CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-ob): 314 passed, 0 failed, 7 ignored.
- Full `npm test`, run once: vitest 134 files / 2031 tests pass, and every browser script before test-r27a passes. The chain stops at test-r27a. I ran the remaining 66 commands (rest of `test`, then `posttest`) in order in one gated run: 65 pass, test-r27g fails. That includes test-settings-import, test-daily-notes, test-template-create, test-paste, test-ribbon, the new test-obsidian-vault (25 checks) and every posttest script.
- The two failures are environmental, not from this branch. Both fail the same way on main's tree (180a5b8, run from /tmp/grove-s1208-ob-before):
  - test-r27a ("status bar is a right-hand cluster") and test-r27g ("pills … icon and label on the left") check computed `justify-content`;
  - Chromium 158 reports the CSS `flex-end` as `flow-end`, and `flex-start` likewise fails its check;
  - this branch doesn't change any stylesheet.
- One regression was found by the full run and fixed before the final run: settings.load read the handed-off text before the disk read instead of after (saveEpoch.test.ts, "a note and a setting read during recovery keep the recovered bytes"). Disk is read first again, as on main.
- Screenshots and fixtures the test run rewrote were restored with `git checkout`.

## Net line change

20 files, +1378 / −287 (about +1090 net, the notes not counted). Of that, about 610 lines are the two new tests (obsidianStore.test.ts 319, test-obsidian-vault.mjs 292) and 196 the mapping module. The Obsidian import code and its tests are removed: foreign.ts and foreign.test.ts are −128 net.

## Known gaps

- Grove reads `.obsidian` when the vault opens. A change Obsidian Sync makes while Grove is open shows up at the next open; the watcher still ignores `.obsidian`. A write-back from Grove merges onto the file as it is at that moment, so Sync's change is not lost.
- `trashOption: "system"` (Obsidian's default) has no system-trash equivalent in Grove, so deleted files go to `.trash` as before.
- Obsidian font settings that list several families fall back to Grove's default font. Community themes and CSS snippets are not applied.
- page-preview.json (Ctrl to hover) and workspace.json are not read.
- The real Tauri app was not run in a headless compositor this round. The backend's `.obsidian` reads and writes are covered by cargo tests on real files, and the click test runs against the mock backend.
- Obsidian's key names come from its documented formats and observed files. `autoConvertHtml` and canvas.json's `snapToGrid`/`snapToObjects` are the least certain. A wrong guess only adds an unused key to that file; it can't remove or change another key.
