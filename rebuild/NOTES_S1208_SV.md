# S1208 SV notes: twelfth real-app day

Branch `rebuild/s1208-sv`, from main aecca256. The findings, ranked and compared with Obsidian, are in `S1208_SV_FINDINGS.md`.

## What was found and fixed

| # | Kind | Fixed |
|---|---|---|
| 1 | Data-loss risk (from before this round) | Renaming a picture gave it a `.md` extension (`x.png` → `y.png.md`), while its embeds were rewritten to `y.png`. On aecca256 this was reachable from Rename in the editor's image menu. |
| 2 | Broken daily flow (SS item 12) | A base could not be renamed anywhere. With a base open, Delete, Move, Reveal and Copy path were not offered. |
| 3 | Rough spot (ST finding 5) | A base's row names and link properties had no menu. |
| 4 | Rough spot (ST finding 6) | Ctrl+A on a board selected the page's text. |
| 5 | Rough spot (ST finding 7) | The search total left out matches in file names. |

## Changes

| File | Lines | What |
|---|---|---|
| `src/fileOps.ts` | +22 −15 | **1.** `renameTarget`, used by both `renameError` and `renameFile`, works out the new path. A file keeps its folder and its extension: a note's `.md`; a canvas's, base's or drawing's own; or any other file's own. Only a file whose extension the explorer shows (a picture, a PDF) drops a typed copy of it, so `network.png` is not doubled. A note, board, base or drawing shows only its name, so the typed text is the whole name, as before: `Plans.base` for a base gives `Plans.base.base`, and a dotted name such as `v1.2` stays. A file with no extension gets none, where before it got `.md`. Folders rename as before. |
| `src/appCommands.ts` | +3 −3 | **2.** `file()` counts an open base as the current file, as it already did a board or drawing. Delete, Move, Make a copy, Reveal, both Copy path commands and Rename now apply to it. Rename (F2) focuses the inline title only for a note (`ws.active.path`). Any other current file is renamed in the explorer, as boards already were. |
| `src/shell/menus.ts` | +27 −4 | **2.** In the explorer's file menu, a `.base` gets Open in new tab, Open to the right and Make a copy. Every file gets Rename. **3.** A new `link(path, row)` menu: Open in new tab and Open to the right, then Open in new window for a note or board; Rename, Move, Bookmark; Copy path; Reveal. The row's own name adds Delete file. This follows Obsidian's order, minus the two system items Grove does not have. |
| `src/shell/pane.ts` | +19 | **3.** One `contextmenu` listener on the pane's leaf, kept apart from SQ's title code and SU's margin press. It handles a resolved `a.internal-link` inside `.bases-view`, unless the event is already handled: Kanban cards and card properties keep their own menus. `baseLinkPath` reads the file from `data-preview-path` (unescaped, with any `#heading` dropped) or from the link's address, and only an existing file gets a menu. |
| `src/canvas/editing.ts` | +7 | **4.** Ctrl/Cmd+A in the board's key handler selects every card and clears the edge selection. It does nothing while a drag is under way. |
| `src/shell/searchQuery.ts` | +21 | **5.** `nameCount(path, q)` counts the query's non-negated plain words, phrases and `/regex/`es in the file's name. It counts them as one more line, with overlapping matches once, as `matchCount` does. |
| `src/shell/searchView.ts` | +3 −2 | **5.** The total adds `nameCount` for each result. Each file's own count, the Rust search and the TS mirror's counts, and with them the parity corpus, are unchanged. |
| `src/fileOps.test.ts` | +14 | A unit test for 1. |
| `scripts/test-s1208-sv.mjs` | +165 | The regression test (below). |
| `package.json` | +1 −1 | The test runs after `test-s1208-st.mjs` in `npm test`. |

App code: +102 −24, a net +78 lines. No new packages or crates, and no Rust change.

- Menus open at once, with no animation.
- Files stay in Obsidian's formats. A renamed picture is still a picture.
- Base edits are not touched: `bases/cells.ts`, `vaultWrite.ts` and the save on close are RY's.

## Regression tests

`scripts/test-s1208-sv.mjs` drives the mock vault with real CDP clicks, right-clicks and keys. Every check runs and is reported, and the script fails if any check failed.

| Part | Checks |
|---|---|
| Base links | Right-click a row name: the file menu with Delete file. Right-click a link property: the menu without it. "Open to the right" opens the linked note beside the base. |
| Base as current file | With a base open, the six current-file commands are available. F2 starts an explorer rename of the base. Typing a name renames it, and the tab follows. |
| Explorer menus | A base gets Open in new tab, Open to the right, Make a copy, Rename and Delete. An image gets Rename. Renaming `pic.png` to `picture.png` gives `picture.png`, not `picture.png.md`. |
| Board | Ctrl+A after a click on empty board space selects 3 of 3 cards, no edge and no page text. |
| Search | `xylofon` appears 3 times in text and once in a name: "4 results", and the file's own count is still 2. `"Xylofon log"`, found only in a name: "1 result". |

`src/fileOps.test.ts` adds "another file keeps its own extension, typed or not":
- `diagram.png` → `network.png`, typed with or without `.png`;
- `Projects.base` → `Plans.base`;
- `LICENSE` → `COPYING`;
- the same name again does nothing.

Every run went through `gheavy`. The old run checks out aecca256's seven source files, runs, then puts them back (`/tmp/grove-s1208-sv-out/ab.sh`, `ab2.sh`):

| Run | Result |
|---|---|
| `tsc --noEmit` (fixes) | exit 0 |
| `vitest` `fileOps.test.ts` + `src/shell` (fixes) | 22 files, 154 tests passed |
| `vitest` `fileOps.test.ts` (aecca256) | the new test fails, 10 others pass |
| `test-s1208-sv.mjs` (fixes) | 14 of 14 passed, exit 0 |
| `test-s1208-sv.mjs` (aecca256) | 10 of 12 failed, exit 1 |

On aecca256, two checks pass: the base shows its rows, and each file's own search count. Those are the baseline the fixes must keep. Two checks do not run there, because their steps depend on earlier ones: the rename of the base and the rename of the image. On aecca256 the image menu has no Rename, so the rename step cannot be reached.

## Real-app checks

These ran in the private headless sway, on the debug app loading this worktree through Vite on :1490. Screenshots are in `/tmp/grove-s1208-sv-shots`; `d*` are before the fixes, `f*` after them.

- **Base links:**
  - Right-click `Grove launch` in `Projects.base`: the file menu with Delete file (f03).
  - Right-click `Ada Park` in the owner column: the menu without Delete (f04).
  - "Open to the right" opened Ada Park beside the base (f06).
- **Base as the current file:**
  - F2 on the base started the explorer rename with "Projects" selected (f07).
  - Renamed to `Project list` and back: the tab followed both times (f08, f09), and nothing else in the vault changed.
  - The palette's `current file` listed Move, Delete, Reveal, both Copy paths and Make a copy (f10).
  - Make a copy produced `Projects 1.base`, byte-identical to the original (f11).
  - Delete current file sent it to `.trash/Notes/`. The vault's `promptDelete: false` skips the question.
- **Explorer:**
  - The base's menu now has Open in new tab, Open to the right, Make a copy and Rename (f13).
  - The image's menu has Rename (f21).
  - `diagram-3.png` renamed by typing `network-diagram` gave `network-diagram.png`, and its two embeds followed.
  - Renamed back by typing `diagram-3.png`: the name was not doubled, and the vault matched the pristine copy.
  - Before the fix, the same rename gave `network-diagram.png.md` with the embeds pointing at `network-diagram.png`. That file was moved back by hand, and its bytes were intact.
- **Week board:** Ctrl+A selected every card, with the selection toolbar showing and no page text (f22).
- **Search** (f23–f26), each matching Obsidian:

  | Query | Results |
  |---|---|
  | `sourdough` | 172 |
  | `"Idea 21"` | 1 result |
  | `Idea 22` | 140 |
  | `"Rust ownership"` | 173 |

  The per-file counts are unchanged (`2026-10-22` 3, `Idea 22 - Sourdough` 1).

## Before and after

| | Before (aecca256) | After |
|---|---|---|
| Right-click a base row name or link property | no menu | Obsidian's file menu (9 or 8 items) |
| Current-file commands with a base open | 0 of 6 | 6 of 6 |
| F2 on a base | nothing | explorer rename |
| Explorer menu, `.base` / image | 4 / 4 items | 8 / 5 items |
| Rename `diagram-3.png` to `network-diagram.png` | `network-diagram.png.md`, embeds broken | `network-diagram.png`, embeds follow |
| Ctrl+A on Week board | page text selected, no card | every card selected, no edge |
| `sourdough` / `"Rust ownership"` / `"Idea 21"` / `Idea 22` | 169 / 170 / 0 / 137 | 172 / 173 / 1 / 140 (as in Obsidian) |
| Time to show a menu | first frame | first frame (unchanged; no animation) |

## Items left, with steps

These are also in the findings file.

1. **Image explorer menu: Open and Make a copy.**
   - Steps: right-click `diagram-0.png` in the explorer.
   - Obsidian also offers Open in new tab, Open to the right, Open in new window and Make a copy.
   - Grove's `copyNote` would name an image's copy `.md`, so Make a copy needs its own fix.
2. **Explorer names.**
   - Steps: look at Attachments in the explorer.
   - Grove shows `diagram-0.png PNG`; Obsidian shows `diagram-0 PNG`.
   - Changing it changes what each rename edits and what many tests read.
3. **New window for a base.** "Open in new window" is not offered for a base; Grove's note window has not been checked with a base.
4. **Rename location.** F2 on a board or base renames in the explorer; Obsidian renames inline in the header.
5. **SN's area.** SR item 7 / SS item 14 (typing `|` or `#` while the `[[` menu is open) was not exercised.
6. **A note named with `# ^ [ ] |`.**
   - Steps: rename a linked note to `Plan [v2]` (or `C# notes`).
   - Its updated links become `[[Plan [v2]]]`, which Grove does not read as a link.
   - Obsidian warns and goes on. It reads brackets inside `[[…]]`, but not `#` or `|`.
   - Grove still allows these names for notes, as before SV. Notes are renamed through the title, which is SQ's area. Review r1 refuses these names only for other files.
7. **`%XX` in link targets.**
   - Grove's TS link lookup (`links/internal.ts` `bareTarget`) decodes `%20` and the like in every target, wikilinks included.
   - Obsidian reads a wikilink as written. Grove's own Rust index decodes only Markdown links.
   - So a file that already has such a name, or a note renamed to one, still resolves to the decoded name. For example, `[[A%20B]]` opens `A B.md` if that exists.
   - Review r2 refuses such names when an attachment, base, board or drawing is renamed. The lookup itself is unchanged, because changing it touches every link resolution.
8. **The picture view stretches a small picture.**
   - Steps: open a 240×160 PNG in its own tab.
   - It is drawn at its own width but the pane's full height (`r3-f13`).
   - Seen during review r3. SV did not touch the picture view, so it is logged here, not fixed.
9. **"Relative path" links to a same-folder file whose name the vault root also has.**
   - The relative format writes a same-folder link bare: `![[photo.png]]` from `Renamed/Plan.md` to `Renamed/photo.png`.
   - Grove's lookup tries an exact vault path first, so it opens the root `photo.png`.
   - Since review r4, such a move is refused before anything moves. Since r5, a note the updater would write that way is left as it is and reported.
   - Writing `./photo.png` in that case would let the move go ahead. That changes the link format, so it is logged here, not done.

No item fell into SU's, RY's, SF's, SQ's or SN's files. S2 was not touched.

## Known gaps

- Obsidian was compared on 1.14.4 offline, as in earlier rounds. Its two system menu items were not compared further.
- Of the base views, the right-click menu was checked on the table in the real app and in the test. The list view's name link uses the same path (`.bases-list-name`), but it was not opened in the real app.
- One early `tsc --noEmit` ran outside gheavy by mistake; every build and test after it went through gheavy.

## Full suite

`npm test`'s commands ran one at a time through gheavy, carrying on past failures, as in ST (`/tmp/grove-s1208-sv-out/suite.mjs`; log in `suite1.txt`, failure logs in `suite-logs/`). Of 142 commands, 138 passed and 4 failed. The four failures are exactly the known failures on main: test-r27a, test-r27g, test-canvas-notes and test-math. test-bases-card-links and test-bases-cards passed the first time. The run includes `test-s1208-sv.mjs` and `test-s1208-st.mjs`. The tracked screenshots and fixtures the suite rewrote under `rebuild/round*-shots` were restored with `git checkout`.

## Cleanup

Stopped, each by its own pid:
- Grove, with `session.sh quit`.
- Obsidian, as its own process group, before the fixes.
- The private sway and vinput, with `session.sh down`.
- Vite (pid 643479, its cwd checked first).

Port 1490 is free. Only programs started for this round were stopped. The scratch vault `/tmp/grove-s1208-sv-vault` matches `/tmp/grove-s1208-sv-pristine` except for the day's own edits: `Daily/2026-12-18.md`, `Inbox/SV standup notes.md` and `.trash/Notes/Projects 1.base`. Scratch stays in `/tmp/grove-s1208-sv-*`.

## Review r1 fixes

The review (`REVIEW_SV_r1.md`) found one should-fix and one nit.

### 1. Renaming an attachment could break its embeds (should-fix)

**Reproduced first, with real clicks and keys.** The debug app ran in the private headless sway on `/tmp/grove-s1208-sv-vault`, with `Notes/Home network.md` changed to `![[diagram-3.png|200]]`.

1. Right-click `diagram-3.png` in the explorer, choose Rename..., Ctrl+A, type `diagram [1].png`, then Enter.
   - No warning appeared.
   - The file became `diagram [1].png`, and the embeds became `![[diagram [1].png|200]]` and `![[diagram [1].png]]`.
   - The note showed the raw text where the image had been (`r1-g05`).
   - Grove's parser stops at any `[` inside `[[…]]` (`editor/syntax.ts`).
2. Obsidian, on the same steps in its own scratch vault:
   - While the name was typed, it warned "Links will not work with file names containing any of these characters: # ^ [ ] |" (`r1-o03`).
   - On Enter it renamed anyway and wrote the same `![[diagram [1].png|200]]` ("Updated 2 links in 2 files").
   - It still showed the image at 200 px, because its parser reads brackets inside a link (`r1-o04`, `r1-o05`).
   - For `#` and `|`, Obsidian's own links break the same way.

**Fix.** `fileOps.ts` +8 −2. `renameError` refuses, for any file that is not a note or folder, a name containing `# ^ [ ] |`, using Obsidian's words.
- The explorer's rename field already shows `renameError` under the name while typing, and keeps the field open when Enter is refused. So the warning shows as soon as the character is typed, and Enter does nothing but leave the field open with the message. Nothing moves and no link is touched.
- Other ways of writing the link were not used. Grove could keep the file name and write a Markdown link with the path encoded, such as `![](diagram%20%5B1%5D.png)`. But that would replace the user's `![[…|200]]` with a different syntax than Obsidian writes. Teaching Grove's parser Obsidian's bracket rule would touch the editor syntax, the link index and the Rust index, and would still not help `#` or `|`.
- The refusal also covers bases, boards and drawings, which are linked the same way.
- Notes are as before (item 6 above).

**Real-app re-check** (fixed code, same steps, `r1-f01`–`r1-f05`):
- Typing `diagram [1].png` showed the warning, and Enter left the field open with the file and both embeds unchanged (`r1-f03`).
- Ctrl+A, `diagram (1).png`, then Enter: the file moved, the embeds became `![[diagram (1).png|200]]` and `![[diagram (1).png]]`, and Home network showed the image at 200 px (`r1-f04`).
- Renamed back to `diagram-3` from the same menu, then the `|200` was removed by hand. Both scratch vaults match the pristine copy again.

**Regression tests.**
- `test-s1208-sv.mjs` +27 −2: new note `SV/Gallery.md` with `![[pic.png|200]]`. In the explorer: right-click `pic.png`, Rename..., Ctrl+A, then type `pic [1].png`.
  - The rename error reads Obsidian's warning.
  - Enter leaves the field open.
  - `SV/pic.png` is the only `SV/pic*` file.
  - The note still reads `![[pic.png|200]]`.
  - Then Ctrl+A, `picture.png`, Enter, and Update on the link question: the note reads `![[picture.png|200]]`, and opened, it shows an image embed with a visible `img`.
- `fileOps.test.ts`: "an attachment, base or board refuses a name its links would break on":
  - `pic [1].png`, `pic [1]`, `a]b`, `a|b`, `a#b` and `a^b` for a picture;
  - a base and a board;
  - no flush and no `renamePath`;
  - while `C# notes` for a note, `Old [2025]` for a folder and `pic (1) - final.png` still rename.

### 2. The suffix rule, stated and pinned (nit)

The `fileOps` row above and the `renameTarget` comment now say it plainly:
- Only a file whose extension the explorer shows drops a typed copy of it.
- A note, board, base or drawing takes the typed text as its whole name, as before.

New unit test "a note, board, base or drawing takes the typed name whole; a dotted name stays":
- `Plans.base` → `Plans.base.base`;
- `Plan.canvas` → `Plan.canvas.canvas`;
- `v1.2` → `v1.2.md`;
- `Draft.md` → `Draft.md.md`;
- `v1.2` typed for `Notes/v1.2.md` does nothing.

These behaviours are unchanged; the test only pins them.

### Runs (all through gheavy)

| Run | Result |
|---|---|
| `tsc --noEmit` | exit 0 |
| `vitest` `fileOps.test.ts` + `src/shell` | 22 files, 156 tests passed |
| `test-s1208-sv.mjs` (fixed) | 17 of 17 passed, exit 0 |
| `vitest` `fileOps.test.ts`, 9187b963's `fileOps.ts` | the r1 refusal test fails; 12 others pass |
| `test-s1208-sv.mjs`, 9187b963's `fileOps.ts` | the 3 new checks fail: the file became `SV/pic [1].png` and the embed `![[pic [1].png|200]]` |

The first fixed run failed one new check because the image selector was wrong (`.workspace-leaf.mod-active`). The note text was right. After the selector was corrected, the fixed run passed and the old run failed as above.

- **Full suite:** not rerun for r1. The change is one guard in `renameError` and its tests, and the tests on that path were run.
- **Tracked files:** no tracked screenshot or fixture was rewritten.

Net line change for r1: app code +8 −2. Tests: +60 −3.

### Cleanup

Stopped, each by pid: Grove (`session.sh quit`), Obsidian (its own process group), sway and vinput (`session.sh down`), and Vite.

## Review r2 fixes

The review (`REVIEW_SV_r2.md`) found one should-fix and one nit.

### 1. A `%20` in a renamed attachment pointed its embeds at another picture (should-fix)

**Reproduced first, with real clicks and keys** in the private headless sway.
- **Setup:** `Attachments/Site plan.png` was added to each scratch vault as a copy of the green/pink `diagram-0.png`. The orange/blue `diagram-3.png` was embedded as `![[diagram-3.png|200]]` in one note and `![[diagram-3.png]]` in another.
- **Obsidian:**
  - Right-click `diagram-3`, Rename..., Ctrl+A, type `Site%20plan`, then Enter. No warning appeared (`r2-o02`).
  - The file became `Site%20plan.png`, and the embeds became `![[Site%20plan.png|200]]` and `![[Site%20plan.png]]`.
  - The note still showed the orange/blue picture, the renamed file (`r2-o06`). Obsidian reads a wikilink target as written.
- **Grove (33ffabe2):**
  - Right-click `diagram-3.png`, Rename..., Ctrl+A, type `Site%20plan.png`, then Enter. No warning appeared.
  - The file and the embeds changed the same way, but Home network then showed the green/pink "Site plan.png" (`r2-g04`).
  - Grove's TS lookup decodes `%20` in every link target (`bareTarget`).
  - The vault was put back by hand, because renaming back through Grove would have updated the other file's links.

**Fix.** `fileOps.ts` +7 −1. For a file that is not a note or folder, `renameError` now also refuses a name containing `%` followed by two hex digits. That is the pattern both of Grove's decoders read as an escape. The message names the escape: "Links will not work with file names containing “%20”: links read it as an escaped character."
- As in r1, the explorer shows this under the name while typing, and Enter leaves the field open. Nothing moves.
- A `%` not followed by two hex digits is still allowed, such as `50% off`, `100%` or `a%zz`.
- The lookup itself was not changed: decoding only Markdown targets, as Obsidian does, would change how every existing link resolves (item 7).

**Real-app re-check** (fixed code; shots `r2-f00`–`r2-f04`):
- **`Site%20plan.png`:** typing it showed the message, and Enter left the field open. The file and both embeds were unchanged (`r2-f02`).
- **`diagram-3 50% off.png`:** Ctrl+A, then typing this renamed the file and both embeds. Home network showed the orange/blue picture, the right file (`r2-f03`).
- **Back to `diagram-3`:** done from the same menu. The added `Site plan.png` copies and the `|200` were then removed by hand, and both scratch vaults' Attachments and both notes match the pristine copy.

**Regression tests.**
- **`test-s1208-sv.mjs`** (+17 −1): `SV/Site plan.png` (distinct bytes) now sits beside `SV/pic.png` and `SV/Gallery.md` (`![[pic.png|200]]`).
  - In the same explorer rename, Ctrl+A, `Site%20plan.png`, Enter: the message names `%20`, the field stays open, `SV/pic.png` is the only `SV/pic*` file, `SV/Site%20plan.png` does not exist, and the note still reads `![[pic.png|200]]`.
  - After the later rename to `picture.png`, the check reads the embed's target from the note and resolves it with `resolveLink(target, 'SV/Gallery.md', ws.vault.fileRefs())`, the lookup Live Preview uses (`editorHost.resolve`). It must be `SV/picture.png`.
  - An image with width cannot tell the two files apart, as the review said. The first try fetched the image's blob to compare its bytes, but `connect-src` blocks `fetch` of a blob URL, so the check reads the resolved path instead.
- **`fileOps.test.ts`:** "an attachment refuses a name with a %XX escape its links would decode":
  - refused: `Site%20plan.png`, `Site%20plan`, `a%2Fb` and `x%e9y.png` (each message names its escape), and a drawing renamed `Flow%20v2`, with no flush and no `renamePath`;
  - allowed: `50% off.png`, `100%.png`, `a%zz.png` and `a%2.png`, and `50% off.png` renames.

### 2. A drawing in the suffix test (nit)

The suffix test now covers `.excalidraw`:
- `Sketches/Flow.excalidraw` given `Plan.excalidraw` → `Plan.excalidraw.excalidraw`;
- given `Plan` → `Plan.excalidraw`.

### Runs (all through gheavy)

| Run | Result |
|---|---|
| `tsc --noEmit` | exit 0 |
| `vitest` `fileOps.test.ts` + `src/shell` | 22 files, 157 tests passed |
| `test-s1208-sv.mjs` (fixed) | 17 of 17 passed, exit 0 |
| `vitest` `fileOps.test.ts`, 33ffabe2's `fileOps.ts` | the r2 `%XX` test fails; 13 others pass |
| `test-s1208-sv.mjs`, 33ffabe2's `fileOps.ts` | 3 checks fail: the pic was renamed to `Site%20plan.png` and the embed `![[Site%20plan.png|200]]` resolves to `SV/Site plan.png` |

The first two fixed runs failed only on the new "shows that picture" check, because its blob fetch was blocked as described above. The rename steps passed in both. Once the check resolved the path instead, the fixed run passed and the old run failed as above.

- **Full suite:** not rerun for r2. The change is one more guard in `renameError`, and the tests on that path were run.
- **Tracked files:** no tracked screenshot or fixture was rewritten.

Net line change for r2: app code +7 −1. Tests: +37 −1.

### Cleanup

Stopped, each by pid: Obsidian (its own process group), Grove (`session.sh quit`), sway and vinput (`session.sh down`), and Vite. Port 1490 is free.

## Review r3 fixes

The review (`REVIEW_SV_r3.md`) found two should-fixes and one nit. Both should-fixes had the same cause: a rename or move could rewrite a working link so that it opened a different file, although the new name was clean.

### 1 and 2. A rewritten link could open another file (should-fixes)

**Reproduced first, with real clicks and keys**, on r2's `fileOps.ts` (51821956), in the private headless sway with the debug app. The scratch vault was `/tmp/grove-s1208-sv-r3vault`:
- three solid pictures: red `Site%20A/r3photo.png`, green `Site A/plan.png` and blue `shot.png`;
- the note `plan2.png.md`;
- `Gallery.md`, with `![[r3photo.png|200]]` and `![[shot.png|120]]`.

Shortest links were on (the default).

1. **To a note (finding 2).**
   - Right-click `shot.png`, Rename..., Ctrl+A, type `plan2.png`, Enter, then Update.
   - The file became `plan2.png` and the embed `![[plan2.png|120]]`.
   - Grove's lookup tries `plan2.png.md` first, so Gallery showed "“plan2.png” could not be loaded." in place of the blue picture (`r3-b05`).
2. **Through an escaped folder (finding 1).**
   - Expand `Site%20A`, right-click `r3photo.png`, Rename..., Ctrl+A, type `plan.png`, Enter, then Update.
   - The file became `Site%20A/plan.png`. Its name now clashed with `Site A/plan.png`, so the updater wrote the path: `![[Site%20A/plan.png|200]]`.
   - The lookup read that as `Site A/plan.png`, and Gallery showed the green picture in place of the red one (`r3-b09`).
   - No escape was typed.

The vault was then reset from its pristine copy.

**Fix.** `fileOps.ts` +45 −5, `links/internal.ts` +10.
- **The check.** Before a file other than a note or folder is renamed or moved, `linksFollow` asks the backend which notes link to it (`api.linkSources`). For each one, it works out the link a rename would write there, with the files as they will be after the move. That link is the updater's own `linkPath` in the vault's link style, wikilink or Markdown. It then resolves that link with `resolveLink`, the lookup Live Preview uses.
  - If any such link would open another file, or none, nothing moves.
  - The message names both files: "Links to “r3photo.png” would open “Site A/plan.png” at “Site%20A/plan.png”, so it was not moved there."
- **Where the message shows.** A rename shows it under the name in the explorer field, which stays open. A move from "Move file to..." or a drag shows it in a notice: those callers only log a failed move, so before this a refusal there would have been silent.
- **New export.** `links/internal.ts` adds `writtenLinkResolves`, which reuses `linkPath` and `resolveLink` and writes nothing.
- **Unaffected.** A file nobody links to is not checked. A `%` in a parent folder is not refused as such: a shortest link that is unique leaves the folder out and still opens the file, so that rename goes ahead.
- **Cost.** One more read-only `link_sources` call per attachment rename or move. Notes and folders are as before.

**Real-app re-check** (fixed code; same vault reset; `r3-f01`–`r3-f12`):
- **`r3photo.png` → `plan.png`:** refused with the message above (`r3-f03`). Files and Gallery unchanged.
- **`shot.png` → `plan2.png`:** refused with "Links to “shot.png” would open “plan2.png.md” at “plan2.png”…" (`r3-f06`). Files and Gallery unchanged.
- **The safe case:** `r3photo.png` → `site photo.png` in the same `Site%20A` folder went ahead after Update. Gallery reads `![[site photo.png|200]]` and still shows the red picture (`r3-f09`).
- **A move:**
  - First, a green `Site A/shot.png` was added beside the root `shot.png`.
  - Then: right-click the root `shot.png`, Move file to..., type `Site%20A`, Enter.
  - A notice said "Links to “shot.png” would open “Site A/shot.png” at “Site%20A/shot.png”, so it was not moved there." Nothing moved, and Gallery still showed the blue picture (`r3-f12`).
- **Obsidian:** not re-run for r3. The machine rebooted between sessions and cleared `/tmp`, including the private Obsidian profile. Grove's refusals write nothing, so files stay in Obsidian's format.

**Regression tests.**
- **`test-s1208-sv.mjs`** (+59): an `R3/` set in the mock vault. `R3/Site%20A/r3photo.png` and `R3/Site A/plan.png` hold different text. There are also `R3/shot.png`, the note `R3/plan2.png.md`, and `R3/Gallery.md` with both embeds. Each check is a real right-click, Rename..., Ctrl+A, typing and Enter:
  - `r3photo.png` → `plan.png` is refused naming `R3/Site A/plan.png`, with the file and the note unchanged;
  - `shot.png` → `plan2.png` is refused naming `R3/plan2.png.md`, with the file and the note unchanged;
  - `r3photo.png` → `site photo.png` goes ahead, the note reads `![[site photo.png|200]]`, and `resolveLink` gives `R3/Site%20A/site photo.png`.
- **`fileOps.test.ts`**:
  - "an attachment rename whose rewritten links would open another file is refused": the two-folder case, the `plan.png.md` case, and the safe shortest-link case in a `Site%20A` folder, which renames;
  - "an attachment move … is refused": absolute links into `Site%20A` beside `Site A/pic.png`, shortest links with a clashing name, and a unique name that moves.
- **Existing test changed:** the drawing-rename test now gets two `linkSources` answers, because the check asks before the rename does, and a `linkStyle`.

### 3. The `%XX` rule names only what the lookup decodes (nit)

`renameError` now refuses an escape only if `decodeURIComponent` would change the name, as `bareTarget` reads it.
- A lone `%e9` (not UTF-8, so read as written) is now allowed.
- `%20`, `%2F` and `caf%C3%A9` are still refused.
- Plain `50%` and `100%` stay allowed.

The unit test now covers `caf%C3%A9.png` (refused) and `x%e9y.png` (allowed).

### Runs (all through gheavy)

| Run | Result |
|---|---|
| `tsc --noEmit` | exit 0 |
| `vitest` `fileOps.test.ts` + `src/shell` + `src/links` | 28 files, 210 tests passed |
| `test-s1208-sv.mjs` (fixed) | 20 of 20 passed, exit 0 |
| `vitest` `fileOps.test.ts`, 51821956's `fileOps.ts` | the r2 `%XX` test (its new `%e9` case) and both r3 tests fail; 13 others pass |
| `test-s1208-sv.mjs`, 51821956's `fileOps.ts` | the 3 new checks fail: neither rename is refused, and the safe step finds its file gone |

Earlier runs of the new browser checks failed because of the test, not the fix:
- **Fixture names:** R3's `pic.png` and `photo.png` were already the names of other files in the mock vault, so the embeds resolved elsewhere. They were renamed to `r3photo.png`.
- **Escape:** the helper pressed Escape after every Enter, which dismissed the "Update links?" question. It now does so only while the field is still open.
- **Killed while waiting:** two gheavy waits were killed while waiting for the lock (exit 143), so nothing ran in them.

The final runs above are the 2026-12-20 ones.

- **Full suite:** not rerun for r3. The change is the pre-move check in `fileOps` and its tests. The tests on that path, plus `src/links` and `src/shell`, were run.
- **Tracked files:** no tracked screenshot or fixture was rewritten.

Net line change for r3: app code +55 −5. Tests: +112 −3.

### Cleanup

Stopped, each by pid: Grove (`session.sh quit`), sway and vinput (`session.sh down`), and Vite. Port 1490 is free. A `grove` process from SU's build was running and was left alone. Scratch is in `/tmp/grove-s1208-sv-*`.

## Review r4 fixes

The review (`REVIEW_SV_r4.md`) found three should-fixes and one nit. All three should-fixes came from r3's check predicting the link a rename would write instead of looking at the links actually there. It used the vault's link style, not each link's own syntax. It looked at one file, not a moved folder's contents. And it resolved the target as a string without asking whether the editor would parse it as a link.

### Reproduced first, with real clicks and keys

These ran on a05b3212's `fileOps.ts`, `links/internal.ts` and `links/update.ts`, in the private headless sway with the debug app. The scratch vault was `/tmp/grove-s1208-sv-r4vault`, with solid pictures:
- a red `Old/pic.png` and a green `Site A/pic.png`;
- a blue `Site [B]/shot.png` and a yellow `Other/plan.png`;
- for finding 1, a red `Site%20A/red.png` beside a green `Site A/plan.png`.

`Gallery.md` holds `![[Old/pic.png|200]]`, `![[shot.png|120]]`, `![shot](shot.png)` and `![[red.png|200]]`. Shortest links were on.

1. **A folder rename (finding 2).**
   - Right-click `Old`, Rename..., Ctrl+A, type `Site%20A`, Enter, then Update.
   - The folder moved, and Gallery's embed became `![[Site%20A/pic.png|200]]`, which showed the green picture (`r4-b05`).
2. **A wikilink the parser cannot read (finding 3).**
   - Expand `Site [B]`, right-click `shot.png`, Rename..., type `plan.png`, Enter, then Update.
   - The embed became `![[Site [B]/plan.png|120]]` and Gallery showed it as plain text (`r4-b11`).
   - The Markdown link became `![shot](Site%20[B]/plan.png)` and still showed blue.
3. **Markdown links on, with a wikilink already there (finding 1).**
   - In Settings, Files and links, turn off "Use [[Wikilinks]]". Grove wrote Obsidian's `"useMarkdownLinks": true` to `.obsidian/app.json`.
   - Expand `Site%20A`, right-click `red.png`, Rename..., type `plan.png`, Enter, then Update.
   - r3's check predicted a Markdown link (`Site%2520A/plan.png`) and let the rename through. The updater kept the wikilink, writing `![[Site%20A/plan.png|200]]`, which showed the green picture (`r4-b20`).

### Fix: check the rewrite itself, inside the move

`fileOps.ts` +17 −29, `links/internal.ts` +20 −16, `links/update.ts` +47 −10.
- **`rewriteLinks` reports what it writes.** It takes an optional `written` callback. For each link it rewrites, the callback gets the syntax (wikilink or Markdown), the target exactly as written (Markdown targets encoded, without alias or size) and the path it is meant for. It costs nothing when the callback is absent.
- **`wrongRewrite` (links/update.ts).** It builds the same `LinkMoves` as `updateLinks` (the shared code is now `movesFor`), for every file under the moved path and with the files as they will be after the move. It then runs `rewriteLinks` over each linking note's current text (open editor first, else disk), from the note's own new place, and writes nothing. For each written link to a file other than a note:
  - a wikilink whose target holds `[`, `]`, `|` or `#` fails, because the editor parser ends or splits the link there. This includes folder parts actually written;
  - any link fails if `resolveLink`, the lookup Live Preview uses, finds another file or none.
  - A unique shortest name leaves the folder out, so `Site [B]/blueshot.png` passes.
  - Links to notes are not checked, as before.
- **Where it runs.** In `relocateHeld`, after the snapshot (`before`) and the `linkSources` query it already takes, and before `api.renamePath`. One snapshot and one query serve both the check and the update; r3's separate `linksFollow` query is gone. A refusal throws before anything moves. The existing catch releases the held saves, and coordinated peers are aborted as for any failed move.
- **Messages.** "A link to “pic.png” at “Site%20A/pic.png” would be written as “Site%20A/pic.png”, which would open “Site A/pic.png”, so nothing was moved." If the link would open nothing, or not parse, the message ends "…which would not open it, so nothing was moved."
  - A rename shows the message under the name field, as before.
  - `moveFile` shows it in a notice (a new `LinkRedirect` error class), because the move prompt and a drag only log failures.
- **Removed (dead).** r3's `linksFollow` (fileOps.ts) and `writtenLinkResolves` (links/internal.ts).

### Real-app re-check

Fixed code, fresh vault, same steps (`r4-f00`–`r4-f21`):
- **`Old` → `Site%20A`:**
  - The first try hit the ordinary "There's already a file with the same name", because this vault also has a `Site%20A` folder.
  - So `Site%20A` was first renamed to `Reds`. That is safe (`![[red.png|200]]` is unique) and went ahead after Update.
  - Then `Old` → `Site%20A` was refused under the field with the message above (`r4-f05`). Nothing moved, and Gallery was unchanged and still red.
- **`Site [B]/shot.png` → `plan.png`:** refused, "A link to “plan.png” at “Site [B]/plan.png” would be written as “Site [B]/plan.png”, which would not open it…" (`r4-f08`).
  - In the same field, `blueshot.png` went ahead after Update.
  - Gallery reads `![[blueshot.png|120]]` and `![shot](blueshot.png)`, and both show blue (`r4-f10`).
- **Markdown links on:**
  - `Reds` was renamed back to `Site%20A` (allowed), and wikilinks were turned off with a real click.
  - `red.png` → `plan.png` was refused, naming `Site A/plan.png` (`r4-f16`). Nothing moved.
- **The reverse (wikilinks on, only a Markdown link):**
  - The vault was `/tmp/grove-s1208-sv-r4md`, with `Site%20A/red.png`, `Site A/plan.png` and a Gallery with only `![red](red.png)`.
  - `red.png` → `plan.png` went ahead (r3 refused it). Gallery reads `![red](Site%2520A/plan.png)` and still shows red (`r4-f21`).
- **Not done in the real app:** moving `Old` into an existing `Site%20A` beside `Site A/Old/pic.png`. It runs the same check in the same place as the folder rename and is covered by the unit test.
- **Obsidian:** not re-run (no private profile since the reboot; see r3). Refusals write nothing. The Markdown-link setting was saved as Obsidian's own `useMarkdownLinks`.
- **A slip of mine during the session:** I sent `vinput` a `sleep 1.5`, but it takes whole milliseconds. It crashed, and the next input hung on the fifo. I stopped that job and restarted `vinput` the way `session.sh up` does, on the private socket, then carried on.

### Regression tests

- **`fileOps.test.ts`.** Each case now gives the linking note's real text, and the check runs on it:
  - "an attachment rename…" adds finding 1:
    - with Markdown links set, `![[pic.png|200]]` is refused;
    - with wikilinks set, `![shot](pic.png)` alone renames;
    - a note with both is refused;
    - with Markdown links set, a Markdown link alone renames.
  - New: "a folder rename or move checks the links to every file in it":
    - `Old` → `Site%20A` beside `Site A/pic.png` is refused;
    - moving `Old` into an existing `Site%20A` beside `Site A/Old/pic.png` is refused;
    - `Old` → `Pictures` renames;
    - a note inside `Old` linking to its own picture by a relative path renames with the folder.
  - New: "a written wikilink whose folder holds [ ] | or #…":
    - for `Site [A]`, `Site|A` and `C#`, a rename to a name `Other/` also has is refused, and a unique name renames;
    - a Markdown link in `Site [A]` renames.
  - The drawing test now gets one `linkSources` answer and Gallery-like text for its linking note.
- **`test-s1208-sv.mjs`** (+31 −2):
  - **Nit:** `type` now sends one `keyDown`/`keyUp` per character, not `Input.insertText`, for every rename. A new check types `pic`, then ` [`, then `1].png` key by key. It shows no warning after `pic` and shows the warning as soon as `[` is typed.
  - **New `R4/` fixtures:** `Old/r4pic.png`, `Site A/r4pic.png`, `Site [B]/r4b.png`, `Other/plan4.png` and `Gallery.md`. With real right-click, Rename..., Ctrl+A, key-by-key typing and Enter:
    - `Old` → `Site%20A` is refused naming `R4/Site A/r4pic.png`, with the folder and Gallery unchanged;
    - `Site [B]/r4b.png` → `plan4.png` is refused as "would not open it", with the file and Gallery unchanged.

### Runs (all through gheavy)

| Run | Result |
|---|---|
| `tsc --noEmit` | exit 0 |
| full `vitest run` | 150 files, 2318 tests passed |
| `vitest` `fileOps.test.ts` + `src/shell` + `src/links` (final tree) | 28 files, 212 tests passed |
| `test-s1208-sv.mjs` (fixed) | 23 of 23 passed, exit 0 |
| `vitest` `fileOps.test.ts`, a05b3212's three files | 4 fail (see below); 14 pass |
| `test-s1208-sv.mjs`, a05b3212's three files | the 2 new R4 checks fail; the per-key typing check passes (it tests the test, not the fix) |

- **The four old-code unit failures:** both r3 tests (their new finding-1 cases), the folder test, the wikilink-delimiter test, and the drawing test. The drawing test fails only because the old code asks `linkSources` twice and the mock now answers once.
- **The second old-code browser check** reports "no such file": on the old code the folder rename before it went through and left its Update dialog open.
- **First runs:**
  - Two `tsc` errors: argument destructuring in `rewriteLinks`, and an assignment to the read-only `editors` in the drawing test. Both fixed.
  - One stale assertion: `flush` is now called because the check runs inside the move, after saves are flushed. Removed.
- **Tracked files:** no tracked screenshot or fixture was rewritten.

Net line change for r4: app code +84 −55 (r3's prediction removed). Tests: +91 −28.

Still deferred, as logged: the lookup decodes `%XX` in existing wikilinks (item 7). Newly written wrong targets are now refused.

### Cleanup

Stopped, each by pid: Grove (`session.sh quit`), sway and vinput (`session.sh down`), and Vite (pid 343102, cwd checked). Port 1490 is free. Scratch is in `/tmp/grove-s1208-sv-*` (vaults `r4vault`, `r4pristine` and `r4md`; shots in `/tmp/grove-s1208-sv-shots`).

## Review r5 fixes

The review (`REVIEW_SV_r5.md`) found one should-fix and one nit.

### 1. The updater could still write a redirect from a text the check never saw (should-fix)

r4 checked each linking note's text once, before the move. The updater reads each note again, and rewrites again after a change on disk or a later move. None of those rewrites were checked, and a note the check could not read was skipped.

**Reproduced first, with real clicks and keys**, on f6f0026d's `fileOps.ts` and `links/update.ts`, in the private headless sway with the debug app. The vault was `/tmp/grove-s1208-sv-r5vault`: a red `Site%20A/pic.png`, a green `Site A/plan.png`, and `Gallery.md` with only `![shot](pic.png)`.
- Gallery's tab was closed with its ×, so the updater reads it from disk.
- Expand `Site%20A`, right-click `pic.png`, Rename..., Ctrl+A, type `plan.png`, Enter. The check passed (the Markdown link is written encoded), the file moved, and "Update links?" opened.
- With the question open, Gallery was changed on disk from the shell to `![[pic.png|200]]`. After 4 s, Update was clicked.
- Gallery became `![[Site%20A/plan.png|200]]`. Reopened, it showed the green picture (`r5-b05`).

**Not reproduced in the app:** a transient failed read during the check followed by a successful read in the updater. A real read cannot be made to fail on cue in the app. That case is covered by a unit test.

**Fix.** `links/update.ts` +38 −16:
- **One shared check.** `misread(link, from, files)` is the per-link check from r4: a wikilink target holding `[ ] | #`, or a lookup that finds another file or none. Both callers use it:
  - `wrongRewrite` (before the move);
  - `updateLinks`' one `rewrite` step.
- **Every rewrite is checked.** `rewrite` is the only place the updater computes a rewrite: on the first read, the re-read after a change on disk, the reread after a move during a read, and the recompute after a later move. Each runs with the `written` callback, from the note's current path and against the files as they are after the move.
- **An unsafe note is left as it is.** It is marked `unsafe`, and its result counts no links.
  - In the first pass it joins the unread notes.
  - At write time it joins `missed`.
  - Either way, once the update is accepted, it is named in the existing notice through `failed`: "Grove could not update the links to “plan.png” in 1 note: Gallery.md. Their links may still point at “pic.png”." `main.ts` is unchanged.
- **Nothing else changes.** The check before the move still refuses what it can see. The updater's check covers what it could not.

**Real-app re-check** (fixed code, same steps, fresh vault):
- **Gallery changed while asked:** Gallery stays `![[pic.png|200]]`, the file is `Site%20A/plan.png`, and the notice above names `Gallery.md` (`r5-f02`).
- **Control (no change during the question):** Gallery becomes `![shot](Site%2520A/plan.png)` and, opened, shows the red picture (`r5-f05`, `r5-f06`).

### 2. The vault is checked again after the check's reads (nit)

In `relocateHeld`, the `staleRoot` test and its release path are now one `switched()` step. It runs before `wrongRewrite`, as before, and again after it. The second run is in the same turn as `api.renamePath`, as the comment there says. `fileOps.ts` +7 −3.

### An existing test changed

"folder, subfolder, note and image moves write what the per-pair code wrote, in every link format" failed on the fix: 1530 links instead of 1972 for `Moved → Renamed`, relative. A temporary log showed every rejected link was the same case. In relative format, a note inside the moved folder linking to its own `photo.png` gets `![[photo.png]]`, and Grove's lookup opens the vault's root `photo.png` (item 9 above). That is a real redirect.
- In the app, r4's check before the move already refuses such a move. The test calls `updateLinks` directly, so it hit the updater's new check.
- The test still checks that the per-pair reference reproduces the historical hashes and counts.
- It now also checks that the updater writes exactly the reference text for every note it writes.
- Every note it leaves is reported through `failed`, and each such note is confirmed independently: one of its wikilinks went to a moved file and, as written, resolves to another.

### Regression tests

- **`links/update.test.ts`** (+96 −9), with the r4 pair (`Site%20A/pic.png` → `plan.png` beside `Site A/plan.png`):
  - control: `![shot](pic.png)` alone is written `![shot](Site%2520A/plan.png)` and nothing is reported;
  - Gallery changed on disk to `![[pic.png|200]]` while `ask` is open (with the change mark): nothing is written, and `failed` gets `Gallery.md`;
  - the check's read fails, so `wrongRewrite` returns null, then the updater reads `![[pic.png|200]]`: nothing is written, and `failed` gets `Gallery.md`;
  - a later move, while asked, brings `Other/z.png` to `Site A/plan.png`, so the recomputed rewrite would write the path: nothing is written, and the note is reported.
- **`fileOps.test.ts`** (+23): a vault switch that seals writes during the check's read stops the rename before `renamePath`, and logs the usual warning. Once unsealed, the same rename goes ahead, so the hold was released.
- **`test-s1208-sv.mjs`** (+36): an `R5/` set (`Site%20A/r5pic.png`, `Site A/r5plan.png`, `Site%20A/r5pic2.png`, `Site A/r5plan2.png`, `Gallery.md` with two Markdown links). Real right-click, Rename..., Ctrl+A, key-by-key typing, Enter, and a click on Update:
  - control: `r5pic.png` → `r5plan.png` writes `![shot](R5/Site%2520A/r5plan.png)`, which resolves to the file;
  - `r5pic2.png` → `r5plan2.png`, with Gallery changed on disk to a wikilink (`api.writeNote` and `vault.written`, as the other suites simulate an outside edit) while Update is asked: Gallery is left exactly as changed, and the notice names `R5/Gallery.md`.

### Runs (all through gheavy)

| Run | Result |
|---|---|
| `tsc --noEmit` | exit 0 |
| full `vitest run` (final tree) | 150 files, 2323 tests passed |
| `test-s1208-sv.mjs` (fixed) | 25 of 25 passed, exit 0 |
| `vitest` `fileOps.test.ts` + `links/update.test.ts`, f6f0026d's two files | the 4 new tests fail (seal recheck, changed while asked, failed first read, later move); 33 pass |
| `test-s1208-sv.mjs`, f6f0026d's two files | only the changed-while-asked check fails: Gallery got `![[R5/Site%20A/r5plan2.png|200]]`; the control passes |

Earlier runs, all fixed before the final ones:
- **A slip of mine:** my first edit of `relocateHeld` dropped the `linkSources` line, so the first "fixed" run failed everywhere ("sources is not defined"). The line was restored. The old-code half of that run was unaffected, and its results are the ones above.
- **The hash test:** see above.
- **Sort timing:** "sorts 10,000 rows inside the 50ms ceiling" (`bases/edge.test.ts`) failed once under load. It passed when rerun alone, and in the final full run.

Tracked files: no tracked screenshot or fixture was rewritten.

Net line change for r5: app code +45 −19. Tests: +155 −9.

### Cleanup

Stopped, each by pid:
- Grove (`session.sh quit`);
- sway and vinput (`session.sh down`);
- Vite (pid 637022, cwd checked).

Port 1490 is free. Scratch is in `/tmp/grove-s1208-sv-*`: the vaults `r5vault` and `r5pristine`, and the shots in `/tmp/grove-s1208-sv-shots`.

## Review r6 fixes

The review (`REVIEW_SV_r6.md`) found one should-fix.

### 1. A file added while "Update links?" is open could still redirect a written link (should-fix)

The updater checked written links against the pre-rename file list, moved to where the move put things. A file created while the question was open never entered that list. A rewrite kept from before the question was written without being checked again.

**Reproduced first, with real clicks and keys**, on 9df2d200's `links/update.ts`, in the private headless sway with the debug app. Each vault held a red root `pic.png` and `Gallery.md`:
- vault A (`/tmp/grove-s1208-sv-r6a-pristine`): `![shot](pic.png)`;
- vault B (`…-r6b-pristine`): `![[pic.png|200]]`.

The steps each time: right-click `pic.png`, Rename..., Ctrl+A, type `plan.png`, Enter. While "Update links?" was open, files were changed from the shell. After 4 s, Update was clicked.

1. **A, Gallery's tab closed; note created and Gallery edited at once.**
   - The edit was not seen as a change before the write. The updater wrote its kept Markdown rewrite, so Gallery became `![shot](plan.png)`, and Grove's merge kept the edit in a "Gallery (conflicted copy …).md".
   - The written link is still a redirect: the lookup tries `plan.png.md` first, so the embed showed "“plan.png” could not be loaded." (`r6-b04`).
2. **A, Gallery open (the app restored its tab); note created, 3 s later Gallery edited.**
   - Gallery became `![[plan.png|200]]`, the review's exact result. The embed opened the note and showed "“plan.png” could not be loaded." (`r6-b07`).
3. **B; note created only.**
   - The kept rewrite `![[plan.png|200]]` was written, with the same result (`r6-b10`).

**Fix.** `links/update.ts` +35 −10:
- **Old links still resolve against the original snapshot.** The rewrite is unchanged.
- **Each rewrite keeps the links it writes** (`Source.links`, from the `written` callback).
- **The check uses the vault's files as they are now.** That is `vault.fileRefs()`, without this move's old paths, plus its new paths in case the list has not caught up with the move. The list is rebuilt only when the vault list or the move generation changes, so the lookup indexes one array.
- **Checked when computed, and again just before the write.** This covers a result kept from before the question. A note that fails either time is left as it is and named in the existing failed-notes notice.
- **In unit tests** a fake vault without `fileRefs` is checked against the projection, as before.

**Real-app re-check** (fixed code, same steps):
- **Variant A, spaced, Gallery open:** Gallery stays `![[pic.png|200]]`, and the notice reads "Grove could not update the links to “plan.png” in 1 note: Gallery.md…" (`r6-f02`).
- **Variant A, at once, Gallery closed:** the same notice. Gallery is left exactly as edited, with no conflicted copy (`r6-f05`).
- **Variant B:** Gallery stays `![[pic.png|200]]`, with the notice (`r6-f08`).
- **Control (vault B, no note added):** Gallery becomes `![[plan.png|200]]`, no notice, and it shows the red picture (`r6-f09`, `r6-f10`).

**Not done:** Obsidian was not re-run. Refusals write nothing, and the control wrote a plain Obsidian wikilink.

### Regression tests

- **`links/update.test.ts`** (+50 −1). Root `pic.png` → `plan.png`. The vault's `fileRefs` array is replaced with one that includes `plan.png.md` while `ask` is open, with no move event:
  - with Gallery also changed to `![[pic.png|200]]` (and the change mark): nothing is written, and `failed` gets `Gallery.md`;
  - with Gallery already `![[pic.png|200]]` (the kept rewrite): nothing is written, and `failed` gets `Gallery.md`;
  - control: without the added note, the same rename writes `![[plan.png|200]]`.
  - "in every link format" now has an explicit 30 s timeout. It takes about 4.3 s alone on both 9df2d200 and the fix (measured twice each), and hit the 5 s default once under full-suite load.
- **`test-s1208-sv.mjs`** (+43). Root `r6pic.png` and `r6pic2.png`, plus `R6/Gallery.md`. Each check is a real right-click, Rename..., Ctrl+A, key-by-key typing, Enter, then a click on Update. While the question is open, the note is created with `api.createNote`, and Grove installs the list with `vault.refreshFiles()`:
  - A: Gallery is also changed on disk to a wikilink;
  - B: only the note is added.
  - Both times Gallery is left as it is, and the notice names `R6/Gallery.md`.
- **A fixture slip of mine:** the first version put the pictures in `R6/`. There a bare `r6plan.png` has no exact vault path, so the lookup matches by name, and both `R6/r6plan.png` and `R6/r6plan.png.md` match; list order decides. The check uses the same lookup, agreed it opened the picture, and let the write through. That is consistent, not a redirect. The fixtures were moved to the vault root, where an exact path lookup tries `.md` first, as in the review's case.

### Runs (all through gheavy)

| Run | Result |
|---|---|
| `tsc --noEmit` | exit 0 |
| full `vitest run` (final tree) | 150 files, 2325 tests passed |
| `test-s1208-sv.mjs` (fixed) | 27 of 27 passed, exit 0 |
| `vitest` `links/update.test.ts`, 9df2d200's `update.ts` | the 2 new tests fail; 18 pass |
| `test-s1208-sv.mjs`, 9df2d200's `update.ts` (root fixtures) | the 2 R6 checks fail: Gallery got `![[r6plan.png|200]]` and `![[r6plan2.png|200]]` |

Tracked files: no tracked screenshot or fixture was rewritten.

Net line change for r6: app code +35 −10. Tests: +93 −1.

### Cleanup

- **Stopped, each by pid:** Grove (`session.sh quit`), sway and vinput (`session.sh down`), and Vite (pid 866073, cwd checked).
- **A slip of mine:** the cleanup loop's `pgrep -f` also matched its own shell, whose cwd was the app folder, so it signalled that shell, which ended the command. No other process was touched. Port 1490 is free.
- **Scratch** is in `/tmp/grove-s1208-sv-*`: the vaults `r6vault`, `r6a-pristine` and `r6b-pristine`, and the shots in `/tmp/grove-s1208-sv-shots`.

## Review r7 fixes

The review (`REVIEW_SV_r7.md`) found one should-fix.

### 1. A file at the old path, or a destination gone, while "Update links?" is open (should-fix)

The r6 check took the vault's live list but always removed this move's old paths and added its new ones. A new file at an old path was hidden, and a destination deleted meanwhile was put back.

**Reproduced first, with real clicks and keys**, on 5a883475's `links/update.ts`, in the private headless sway with the debug app:
- **Vault C (`/tmp/grove-s1208-sv-r7c-pristine`):** a red root `pic.png`, an empty folder `Art`, and `Gallery.md` with `![[./pic.png|200]]`. The steps:
  - right-click `pic.png`, then Move file to... (the menu opened at once, `r7-b01`);
  - type `Art`, which leaves one suggestion, "Art" (`r7-b02`); Enter.
  - "Update 1 link in 1 file" was asked. A blue `pic.png` was copied into the vault root from the shell. After 4 s the tree showed it (`r7-b04`), and Update was clicked.
  - Gallery became `![[pic.png|200]]` and showed the **blue** picture, with no notice (`r7-b05`).
- **Vault D (`r6b-pristine`, Gallery `![[pic.png|200]]`):** right-click `pic.png`, Rename..., Ctrl+A, type `plan.png`, Enter. While asked, `plan.png` was deleted from the shell; after 4 s, Update was clicked.
  - Gallery became `![[plan.png|200]]`, which shows "“plan.png” could not be found.", with no notice (`r7-b08`, `r7-b09`).

**Fix.** `links/update.ts` +6 −16. The check now takes Grove's installed list (`vault.fileRefs()`) as it is, with no projection:
- **Why that is safe:** fileOps awaits `followMove` (which installs the moved list) before it calls `fileSettings.renamed` and so `updateLinks`, and r5 already makes a later move settle before any write.
- **What it means:**
  - a file at an old path counts;
  - a destination that is gone makes the link open nothing, so the note is left and named in the failed-notes notice;
  - old links still resolve against the pre-move snapshot.
- **In unit tests** a fake vault without `fileRefs` still uses the projection. The r6 per-array cache went with the projection. `indexNotes` already caches per array.

**Real-app re-check** (fixed code, same steps):
- **C:** Gallery stays `![[./pic.png|200]]`, with the notice "Grove could not update the links to “pic.png” in 1 note: Gallery.md…" (`r7-f02`). The untouched relative link now shows the blue file, the one at the path it names.
- **D:** Gallery stays `![[pic.png|200]]`, with the notice (`r7-f03`).
- **Control (C without the new file):** Gallery becomes `![[pic.png|200]]`, no notice, and it shows the red moved picture (`r7-f04`, `r7-f05`).
- **r6 variant B again** (`plan.png.md` added while asked): Gallery stays as it was, with the notice (`r7-f06`).

**Not done:** Obsidian was not re-run. Refusals write nothing, and the control wrote a plain Obsidian wikilink.

### Regression tests

- **`links/update.test.ts`** (+44). `fileRefs` is replaced while `ask` is open:
  - The new list has both `Art/pic.png` and a new root `pic.png`. Nothing is written, and `failed` gets `Gallery.md`.
  - The rename is to `plan.png`, and the new list lacks `plan.png`. Nothing is written, and `failed` gets `Gallery.md`.
  - Control: the move alone writes `![[pic.png|200]]`.
- **`test-s1208-sv.mjs`** (+56). The fixtures are `R7/Gallery.md` with three embeds, root pictures, and an empty `R7Art`. Each check is a real right-click, then "Move file to..." with `R7Art` typed key by key and Enter, or Rename... with Ctrl+A, typing and Enter. Then comes a click on Update. While asked, the file is created or deleted with the API, and Grove installs the list with `vault.refreshFiles()`.
  - Move control: `![[../r7b.png|120]]` becomes `![[r7b.png|120]]`.
  - New root `r7pic.png` after its move: Gallery is unchanged and named in the notice.
  - `r7gone2.png` deleted after the rename: Gallery is unchanged and named in the notice.

### Runs (all through gheavy)

| Run | Result |
|---|---|
| `tsc --noEmit` | exit 0 |
| full `vitest run` | 2326 passed, 2 failed, both outside this change |
| the 2 failures alone (`bases/edge.test.ts`, `editor/config.test.ts`), twice | 22 of 22 passed both times |
| `test-s1208-sv.mjs` (fixed) | 30 of 30 passed, exit 0 |
| `vitest` `links/update.test.ts`, 5a883475's `update.ts` | the 2 new collision tests fail; 21 pass |
| `test-s1208-sv.mjs`, 5a883475's `update.ts` | the 2 R7 collision checks fail: Gallery got `![[r7pic.png|200]]` and `![[r7gone2.png|90]]`; the control passes |

The two full-suite failures are load flakes:
- the 10,000-row sort timing test, which is known to flake;
- a multi-caret Enter test that relies on CodeMirror's syntax parse finishing within its time budget.

Tracked files: no tracked screenshot or fixture was rewritten.

Net line change for r7: app code +6 −16. Tests: +100.

### Cleanup

- **A slip of mine:** the first `session.sh up` was piped into `tail`, which Vite kept open, so the command hung. I stopped my shell (1001946) and Vite (1001968, cwd checked), then ran `session.sh down`. I started again with the output going to a file.
- **Stopped at the end, each by pid:** Grove (`session.sh quit`), sway and vinput (`session.sh down`), and Vite (1004416, cwd checked). Port 1490 is free.
- **Another round's process** was waiting in gheavy for its own session; it was left alone.
- **Scratch:** `/tmp/grove-s1208-sv-r7vault`, `/tmp/grove-s1208-sv-r7c-pristine`, and the shots in `/tmp/grove-s1208-sv-shots`.

## Integration with main 942d6cbe

Review r8 of dc355af2 passed (`REVIEW_SV_r8.md`). Then `INTEGRATE_MAIN_SV.md`: merge local main 942d6cbe (SQ and SW on top of aecca256) and verify the merged tree.

### Merge

`git merge --no-ff 942d6cbe` in `/mnt/build/grove-s1208-sv` gave a conflict in `rebuild/app/package.json`; `src/shell/pane.ts` merged automatically. The merge commit is b4f14f56.

- **`package.json`**
  - Both sides changed only the `test` list. Main added `test-s1208-sq` and `test-s1208-sw`; SV added `test-s1208-sv`.
  - Resolved as main's file with `node scripts/test-s1208-sv.mjs` inserted once, right after `test-s1208-st` (where SV had it). `git diff 942d6cbe -- package.json` is that one insertion. sq, sv and sw each appear once among 129 commands.
  - A slip of mine: my first resolution spliced the wrong lines, leaving a marker and dropping `posttest`. `node -e 'require("./package.json")'` rejected it, and I rebuilt the file from `git show 942d6cbe:rebuild/app/package.json` before committing.
- **`src/shell/pane.ts`**
  - **What each side changed.**
    - Main (SQ): the inline-title rename queue, which listens to `ws.onMove`, `ws.onForget` and `vault.onDiskChange`, plus the title's keydown, blur, focus and input handling and `dispose`.
    - SV: one `contextmenu` listener on the leaf for `.bases-view a.internal-link`, which calls `showMenu(menus().link(...))` synchronously, plus `baseLinkPath`.
  - **The handlers don't overlap.** Main adds no contextmenu handling in pane.ts, and the inline title is never inside `.bases-view`.
  - **Order of a rename.**
    - Main's queue renames through `renameFile`.
    - Its `onMove` listener runs inside `followMove` (`moves.emit`), before the moved list is installed.
    - SV's updater starts after `followMove` (fileOps awaits it before `fileSettings.renamed`), and main.ts doesn't await it.
    - So the title queue is never held by "Update links?", and SV's check still reads the installed list (review r7).
  - **`vault.ts` and `workspace.ts`.** Main only adds listener hooks (`onDiskChange`, `onForget`); `followMove`'s order is unchanged.

### Merged-tree verification (b4f14f56, all through gheavy, one job)

The script was `/tmp/grove-s1208-sv-out/int.sh`. It ran 2026-12-22 00:14–00:50 PST after waiting for the lock. Each step ran on its own with its exit code recorded:
- `npx tsc --noEmit`;
- `npx vitest run`;
- `node scripts/test-s1208-sv.mjs` and `node scripts/test-s1208-sw.mjs`;
- `npm run audit:offline`;
- then every command of package.json's `test` and `posttest` lists, split on ` && ` and each run as `timeout 1200 bash -c "<command>"`. `vitest run` in the list was not repeated.

| Step | Result |
|---|---|
| `tsc --noEmit` | exit 0 (TypeScript 7.0.2, under 1 s; `--listFilesOnly` lists 402 `src/` files) |
| `vitest run` | 150 files, 2332 tests passed |
| `test-s1208-sv` | exit 0, 30 PASS |
| `test-s1208-sw` | exit 0, 26 PASS |
| `audit:offline` | exit 0: "Offline audit passed: 279 source files, dist/, CSP, capabilities and dependencies checked." |
| full list, 143 commands | 139 exit 0; 4 fail: the known baselines |

The four baseline failures:
- `test-r27a`: "status bar is a right-hand cluster";
- `test-r27g`: "pills are 13px normal text…";
- `test-canvas-notes`: "Failed to resolve module specifier \"@codemirror/state\"";
- `test-math`: "KaTeX fonts are loaded from the app itself".

The suite rewrote 60 tracked files, all under `rebuild/round23-shots` … `round33-shots`. They were restored with `git checkout -- rebuild/round*-shots`, and `git status` is clean.

### Real app on the merged tree (private headless sway, debug binary)

Main changed no Rust, so the debug binary from Dec 18 still matches. Vault `/tmp/grove-s1208-sv-int-vault`: `Alpha.md`, `Beta.md` with `See [[Alpha]] and [[Alpha#Top|the top]].`, and `Notes.base`, a table of `file.name` for `.md` files.

1. **Base link menu.** Open Notes, then right-click the "Alpha" link. The screenshot taken right after the press, with no wait, shows the whole file menu (`int-02`). Rename..., Ctrl+A, type `Alpha2`, Enter: "Update 2 links in 1 file" (`int-04`). Update made Beta `See [[Alpha2]] and [[Alpha2#Top|the top]].`, and the base row reads Alpha2 (`int-05`).
2. **Main's inline title with SV's question.** Open Alpha2, then click the title, Ctrl+A, type `Gamma`, Enter, and type `Hello ` at once.
   - The note became `Gamma.md` with `Hello First note.`: the keys went to the body, as SQ intends.
   - Then "Update 2 links in 1 file" was asked (`int-07`). Update made Beta `See [[Gamma]] and [[Gamma#Top|the top]].`, and the status bar reads 2 backlinks (`int-08`).

**Stopped by pid:** the app (`session.sh quit`), sway and vinput (`session.sh down`), and Vite 1184089 (cwd checked). Port 1490 is free.

## Integration with main 1449167a

Brief: `INTEGRATE_MAIN_SV2.md`. Local main moved from 942d6cbe to 1449167a: SU (table backslash guard, pipe escape, right-click margin) and SN (hover previews and instant menus).

### Merge

`git merge --no-ff 1449167a` in `/mnt/build/grove-s1208-sv` gave a conflict in `rebuild/app/package.json` and auto-merged `src/appCommands.ts` and `src/shell/pane.ts`. The merge commit is 6e75d47c.

- **`package.json`**
  - Both sides changed only the `test` line. Main added `test-s1208-su` and `test-s1208-sn`; SV had `test-s1208-sv`.
  - Resolved as `git show 1449167a:rebuild/app/package.json` with `node scripts/test-s1208-sv.mjs` inserted once, after `test-s1208-st`.
  - `git diff 1449167a -- package.json` is that one insertion. In the 131 test commands, sv, su, sn, sw, sq and st each appear once; posttest is main's, unchanged.
- **`src/appCommands.ts`**
  - Main (SU): imports `cellInsertion` and `guardEffects` from `editor/tables`; a template goes into a drawn table cell, escaped; `typingElsewhere` ignores an element no longer on the page.
  - SV: `file()` counts an open base as the open file, and "Rename file" (F2) focuses the title only when a note is open.
  - The merged file has each of these once. Separate lines, no interaction: F2 is gated by `hasFile`, not `canEdit`/`typingElsewhere`.
- **`src/shell/pane.ts`**
  - Main (SU): the scroller's margin mousedown returns for any button but the primary one.
  - SV: the base-link `contextmenu` listener and `baseLinkPath`. The merged file has both, plus SQ's `stopRenameMoves`.
  - The mousedown handler only acts on presses on the scroller, sizer or editor root, never on a link, and a right-click now leaves it at once. SV's link menu is unaffected.
- **Main's other change near SV: `shell/hoverPreview.ts` (SN).** `editorOf` finds the editor from inside a widget via `.cm-editor`. For a link in a base tab there is no `.cm-editor`, so it falls back to the element, as before. It only changes previews inside a note's editor in reading mode (SN's area).

The merge touches no user-facing SV flow (base link menu, F2 on a base, link updates on rename or move), so as the brief allows there was no new real-app session. `test-s1208-sv` below drives those flows with real pointer and key events.

### Merged-tree verification (6e75d47c, through gheavy)

The script was `/tmp/grove-s1208-sv-out/int2.sh`, run with `~/workspaces/remote/bc-share/grove-1208/gheavy /tmp/grove-s1208-sv-out/int2.sh`, 2026-12-22 02:47–02:50 PST. Each step ran on its own with its exit code recorded.

| Command | Result |
|---|---|
| `npx tsc --noEmit` | exit 0 (660 ms) |
| `npx vitest run` | exit 1: 2337 passed, 1 failed (below) |
| `node scripts/test-s1208-sv.mjs` | exit 0, 30 PASS, 0 FAIL |
| `node scripts/test-s1208-su.mjs` | exit 0, 200 PASS, 0 FAIL |
| `node scripts/test-s1208-sn.mjs` | exit 0, 61 PASS, 0 FAIL, "test-s1208-sn: all passed" |
| `npm run audit:offline` | exit 0, "Offline audit passed: 279 source files, dist/, CSP, capabilities and dependencies checked." |

**The vitest failure was a timing flake.**
- `src/drawing/scene.test.ts > speed > parses a 5,000-element drawing in under 25 ms` failed with "expected 25.030792999999903 to be less than 25".
- Neither side of this merge touched the file; it was last changed in 64885026.
- Rerun alone through gheavy (`/tmp/grove-s1208-sv-out/int2b.sh`, `npx vitest run src/drawing/scene.test.ts` three times), it passed 37 of 37 each time.

The suites rewrote no tracked files, and `git status` is clean.
