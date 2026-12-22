# S1208 SK findings: fifth real-app day

## Setup

**Build.**
- Merged main 3d6e758.
- Real Tauri app: a dev-URL debug build at /mnt/build/cargo/grove-s1208-sk/debug/grove, built for this round because write_dispatch.rs changed since SB's build.

**Isolation.**
- A private headless sway (`WLR_BACKENDS=headless`), with its own socket under /tmp/grove-s1208-sk-run.
- `GDK_BACKEND=wayland`, with `DISPLAY` unset.
- Nothing ran on the user's display.

**Input.**
- Real pointer and keyboard through scripts/ra-day/vinput.py.
- Screenshots through grim.

**State and timing.** These came from a page probe, `scripts/sk-day/`, served only by this round's Vite config.
- It reads the app's state.
- It records each key or pointer press, and times it until the first frame after the page changed.
- It notes any frame gap over 50ms as a hitch.

**Vault.**
- Built with `node scripts/sb-day-vault.mjs /tmp/grove-s1208-sk-vault 2026-12-11`.
- 297 files: 60 daily notes, Obsidian `.obsidian` settings, a canvas, a base, embeds, math and footnotes.

**Ranking:** crashes, then data loss, then broken daily flows, then rough spots.
- No crash.
- No data loss. Every edit, rename, move, delete and quit matched the files on disk.

## Fixed in this round

| # | Kind | What | Fix | Test |
|---|------|------|-----|------|
| 1 | Broken daily flow | **Renaming or moving a note, image or folder broke every canvas card that showed it.** The card kept the old path and said "File not found: People/Ada Park.md". All 44 Markdown links were updated, but the board was not. Obsidian updates a board's file cards on an in-app move. | After a move, every board's file cards follow it, in the order the moves landed, beside the link update. Unsaved text this page holds is rewritten once and saves as usual. Any other board is read and written back only over the text that was read, as the board's own write. Open views follow in their own models, so no split overwrites another's unsaved edit. Only the matched `file` strings change; every other byte stays (review r1). Review r2: other windows take the move into their own held text and views and save it first. A board is written only over the disk version that was read, so a newer save or a deletion stays. An unsaved edit made on an older board than the one on disk is kept as a conflicted copy. Undo and redo take each move when it lands. A card editor or gesture is never redrawn under. | `scripts/test-s1208-sk.mjs` part 2 (two splits, a change from elsewhere, closed board, held replies, typing in a card, undo, 150 boards); `src/saveBarrier.test.ts` (other window, save or delete at the write); `src/canvas/document.test.ts` |
| 2 | Rough spot, every time | **A note opened in Reading view landed 76px down, with its title hidden.** This happened from the quick switcher, the explorer or a link, in any pane. Obsidian opens a note at its top. | Pane editors focus Reading-view content with `preventScroll`. WebKitGTK's user agent says `Version/60.5 Safari/605.1.15`, so CodeMirror's workaround for Safari 26 ("breaks preventScroll support") switched it off at load. Every focus was plain: CodeMirror restored the scroll at once, and WebKit scrolled the content's top edge, under the inline title, to the top a moment later. | `scripts/test-s1208-sk.mjs` part 1 |
| 3 | Rough spot | **The window title never changed.** `syncTitle()` calls `setTitle` on every note switch, but the capability file lacked `core:window:allow-set-title`. Each call was refused ("window.set_title not allowed") and became an unhandled rejection in the console. The bar and window switcher always showed the first title. This had been the case since 2026-10-23. | Added the permission. | `src/windowPermissions.test.ts`: every window call the app makes (set title, minimize, toggle maximize, fullscreen, drag regions) has its permission. |

## Not fixed: steps for another builder

4. **SB finding 4: a section embed shows an unresolved footnote as `[^0]`, styled as a link** (low).
   - Steps: open Notes/Weekly digest in Reading view and look at `![[Rust ownership#Why it matters]]`. Its `[^0]` is defined at the end of Rust ownership, outside the section.
   - **What Obsidian shows.** The public forum shows Obsidian does not resolve these either. Footnotes in embedded sections or blocks "show up as regular text". This is in the feature request ["Make footnotes / show work in embedded sections"](https://forum.obsidian.md/t/make-footnotes-show-work-in-embedded-sections-pages-headings-blocks/18832), open since 2021 and confirmed again on 2024-11-26. See also [an earlier report](https://forum.obsidian.md/t/embeded-linked-footnotes-not-displaying-properly/8609).
   - **Grove** matches Obsidian's text, but colours it as a link (`cm-link`) that leads nowhere.
   - **Not changed.** Resolving the reference means adding the source note's definitions to the embedded text. That changes the line mapping that "Edit this block" relies on (embeds.ts, footnotes.ts), which is too much for a low item on the deadline day.
   - **Cheapest next step:** draw an unresolved `[^x]` as plain text.
5. **Page Down / Page Up in Reading view don't page** (rough spot).
   - Steps: open Notes/Long reference in Reading view and press Page Down.
   - On 3d6e758 the view does not move. With fix 2 it moves about 400px, and Page Up brings it back only partway.
   - Obsidian pages by a screen. The keys go to the read-only CodeMirror content, whose cursor motion is what scrolls.
6. **Escape in the search pane clears the query and the results** (low).
   - The field is `<input type="search">`, which WebKit clears on Escape.
   - Steps: Ctrl+Shift+F, type `habit` (168 results), press Escape. The field and results are empty.
7. **The Backlinks pane shows empty "Linked mentions" and "Unlinked mentions" headings, with no counts, while a base is active** (low). It is the same family as SB finding 8, where a canvas shows "No file is open."
8. **Dev server only: a formula stays as source for the whole session if KaTeX's first load fails.** This happened while Vite was discovering and optimising the dependency. `loadMath` remembers the failure. A restart fixes it, and a built app bundles KaTeX, so users don't see it. Noted for anyone reading a day-pass screenshot with raw `$$` source.
9. **Four `npm test` steps fail on 3d6e758's source too, in this worktree** (test harness). The details are in `NOTES_S1208_SK.md`:
   - `test-r27a` (status bar position);
   - `test-r27g` (pill style);
   - `test-canvas-notes` (bare `@codemirror/state` import not resolved);
   - `test-math` (KaTeX fonts).

   To reproduce, run `node scripts/test-r27a.mjs` (and the others) here.

10. **Two limits of the board update after a move, in the vault Rust** (owned by round SF; not changed here). The details are in `NOTES_S1208_SK.md`, "Review r2 fixes", items 3 and 5.
    - Another save that lands inside the backend's version-checked exchange is displaced into file recovery rather than kept at the path.
    - A board with mixed LF and CRLF line breaks comes back all CRLF. This is `NoteFormat::apply`, the same as any canvas save.

## Checked and fine

The times below are from the key or pointer press to the first frame after the page changed.

| Flow | Result |
|---|---|
| Open the vault | It opens on an empty tab, as after RD's finding 6. `.obsidian` settings are honoured: notes go to Inbox, links update with no prompt, and readable line length is on. |
| Today's daily note (ribbon) | Painted in 47ms, from the template with date, tags and sections. |
| Typing | Daily note: median 8ms, worst 33ms (50 keys). Long reference (117,576 characters, Live Preview): median 6ms, p90 7ms, worst 12ms (59 keys), no frame gaps. |
| `[[` link menu | 10–15ms warm and cold, across five tries with two fresh starts. `[[Ada` → Enter completed `[[Ada Park]]`. One 83ms frame gap on the first menu of the day did not happen again. |
| Quick switcher | Opens in 12ms; Enter opens the note in 29ms. |
| Command palette | Opens in 7ms. |
| Explorer context menu | Opens in 15ms. |
| Note switching | Nine quick clicks through the explorer: each painted within 8–26ms, with one 72ms frame gap. |
| Create (Ctrl+N) | Untitled in Inbox; the title takes the name and Enter moves to the body. |
| Rename | Ada Park → Ada Park-Lee from the explorer: all 44 links rewritten on disk in 321ms, with no prompt (`alwaysUpdateLinks`). |
| Move (drag) | Inbox → People; the open tab followed. |
| Delete | Palette "Delete current file" moved it to `.trash/People`. |
| Search | Ctrl+Shift+F opens in 8ms; each key 7–24ms. "compost" gives 172 results, the same as the matches on disk (25 files). A phrase in no note gives 0. |
| Search and replace (r1) | Ctrl+H in a note opens find and replace; Replace all changed the one match on disk. Inputs painted in 16ms at the median, 24ms at worst. |
| Source mode (r1) | "Toggle Live Preview/Source mode" from the palette (13ms) shows the raw front matter; typing 7ms at the median, 8ms at worst; toggles back. |
| Splits and Reading view | Split right from the palette. Ctrl+E switched modes in 17ms. Embeds, callouts, math and footnotes render. |
| Properties | Add property → `mood: focused` written to the front matter in the same frame. |
| Canvas and base | The canvas opened in 13ms; the base table showed 10 rows in 29ms. |
| Backlinks and outline | Compost: 91 linked mentions with context. An outline click marks the heading, at the end of the note too. |
| File recovery | Opens in 8ms with the snapshot diff. |
| Quit and reopen | Text typed just before closing the window was on disk. After reopening, the layout, both panes and the caret were back. |

Overlaps not touched:
- the footnote marker wrapping (SB finding 5, livePreview.ts);
- the caret before the H1 in a fresh daily note (RD finding 8, known).
