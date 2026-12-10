# S1208 RD findings: a second day in the real app, on main d460e82

These come from the real Tauri app (debug build at /mnt/build/cargo/grove-s1208-rd/debug/grove).

- **Where it ran:** only inside a private headless sway (`WLR_BACKENDS=headless`, its own socket). The test vault was /tmp/grove-s1208-rd-vault: RA's day vault, adapted to a dated daily folder `YYYY/MM/YYYY-MM-DD` and to Weekly and Monthly Review templates.
- **Input:** real pointer and keyboard input through a Wayland virtual pointer and keyboard with a US keymap.
- **Timing baseline:** the harness itself takes about 60 ms from key to pixels. Times below include it.

Ranked as the brief asks: crashes, data loss, broken daily flows, then rough spots. **No crashes and no data loss were found.**

| # | Rank | Finding | State |
|---|------|---------|-------|
| 1 | Broken flow (slow) | A rename's link update took 53 s with the Backlinks pane open | **Fixed in RD** |
| 2 | Broken flow | After a reopen, a canvas in a split takes focus and typing goes nowhere | Fixed on RA's branch (3819b14), not on main |
| 3 | Rough spot | Clicking the title of a narrow inactive tab can hit its close button | Logged (T1 design) |
| 4 | Rough spot | A canvas file card shows the note name twice | Logged |
| 5 | Rough spot | Search snippets show whole long paragraphs | Logged |
| 6 | Rough spot | First launch with no saved layout opens the alphabetically first note | Logged |
| 7 | Rough spot | No Ctrl+Q to quit | Logged; check against Obsidian |
| 8 | Rough spot | A new daily note from a template puts the caret before the H1 | Logged; probably the same as Obsidian |
| 9 | Test | `scripts/test-round18.mjs` fails on d460e82: embedded H1 size and padding in Reading view | Logged for FW (not in `npm test`) |
| 9b | Test | `scripts/test-r27a.mjs` fails on d460e82 with this machine's Chromium 158, so `npm test` stops there | Logged for whoever owns the test harness |
| 9c | Test | `test-r27g`, `test-canvas-notes` and `test-math` fail on d460e82 in this environment | Logged |
| 10–12 | Overlaps | Bases owner link shown raw; autocomplete folder hint; canvas edge label cut off | Belong to BV, RP and PL |

## 1. Rename link update with the Backlinks pane open: 53 s (fixed)

This is RA's #14, which RA had logged but not fixed.

**Steps on d460e82:**
1. Generate the day vault with RA's `scripts/ra-day-vault.mjs` (branch rebuild/s1208-ra, 3df04c3) into a `/tmp/grove-s1208-<round>-*` folder, with the default date 2026-12-08. Its guard accepts only `/tmp/grove-s1208-ra-*`, so change that prefix to your round's first. I generated RA's original this way and counted 44 links to `[[Ben Ortiz]]`, one in each of 44 notes:
   - 23 in `Notes/Meetings`;
   - 10 daily notes in `Daily`;
   - 4 in `Inbox`;
   - 4 in `Notes`;
   - 3 in `People`.

   RD's copy also put daily notes in `YYYY/MM/` folders and added review templates and six weekly reviews. One of those reviews is the 45th link. To match, add `Reviews/Weekly/2026-12-02 Weekly Review.md` containing the line `- [ ] Follow up with [[Ben Ortiz]] #followup`.
2. Add 500 notes `Notes/Mentions/Mention <i>.md` for i = 0 to 499, each with this text:

   ```
   ---
   type: log
   ---
   Called [[Ben Ortiz]] about item <i>.

   Also see [[Ben Ortiz]] notes.
   ```

   That is 1,000 more links: 44 + 1 + 1,000 = 1,045 backlinks, as measured.
3. Open the vault in the app, and wait for the link index.
4. Open `People/Ben Ortiz` with the right sidebar showing Backlinks.
5. Click the inline title, select all, type `Ben Ortiz-Lee` and press Enter.

**Result:** the 500 notes on disk were all updated only after **53,132 ms**, and the vault menu kept changing for about 15 s. With the right sidebar closed, the same rename took 1,164 ms.

**Cause:** I counted it on screen in the real app. Each note the link update writes refreshes the link index once. The pane's subscription then:
- rebuilt the whole linked list with the old entries;
- read the backlinks;
- rebuilt the list again.

One rename took **847 rebuilds** of the 1,045-entry list and **about 20 s of main-thread work** in the pane alone. That starved the link update's own writes.

**Fix** (`src/shell/backlinksView.ts`):
- A link-index or file-list change now starts at most one refresh every 400 ms.
- While a read is running, a new change queues one refresh after it.
- A refresh for the same note keeps the current list until the new read is in, then rebuilds once.
- A note switch (`show` or `pane`) still refreshes at once and clears the list straight away.

**After, in the real app** (same vault, pane open):
- Renaming to `Ben Ortiz` was on disk in **631 ms**.
- Renaming to `Ben Ortiz-Lee` was on disk in **430 ms**.
- The pane settled on the 1,045 new entries.

**Regression test:** `scripts/test-backlinks-burst.mjs`. It fails on d460e82 with 240 rebuilds for 120 refreshes.

## 2. A canvas in a split takes focus after a reopen

**Steps:**
1. Open a note on the left and a `.canvas` on the right.
2. Click into the note and close the window.
3. Reopen and type.

**Result:** the canvas pane is active after the restore, and the keys go nowhere. The note on the left has to be clicked first.

This is fixed on RA's branch in 3819b14 ("a board in an inactive pane no longer steals focus on restore") but not yet on main, so I left it to RA's merge.

## 3. A narrow tab's close button sits under its title

**Steps:**
1. Open about eight tabs in one pane, so that the inactive ones narrow to about 45 px. An example is a base tab, shown as `[grid] P...`.
2. Hover such a tab and click the middle of its title.

**Result:** the close button appears on hover over the title and the click closes the tab. I lost the Projects base tab this way; Ctrl+Shift+T brings it back.

This is deliberate T1 design: a tab under 47 px hides its close button until hover, and the button overlays the title. I did not compare this with Obsidian here. Suggestion: on tabs under 47 px, show the close button only on the active tab, so a click on an inactive narrow tab always activates it.

## 4. A canvas file card shows the note's name twice

**Steps:** add a markdown note whose first line is `# <same name>` to a canvas as a file card.

**Result:** the card shows the inline title and then the H1, so the name appears twice. This needs a comparison with Obsidian's file cards. It is canvas work, but not the edge labels PL owns.

## 5. Search snippets show whole long paragraphs

**Steps:** search for a word that occurs in a long paragraph, such as a word from the `Part 380` filler in `Inbox/Brand new idea`.

**Result:** the match row shows the whole paragraph, so one long note fills the results. Trimming to the words around the match would keep the results scannable; compare with Obsidian before changing it.

## 6. First launch with no saved layout opens `vault.notes[0]`

**Steps:** open a vault with no `.obsidian/workspace.json` and no `Welcome.md`.

**Result:** the first note in sorted order opens, here `2026-10-10`. It is harmless but looks arbitrary; compare with Obsidian's first open of a vault. See `src/main.ts:600-633`.

## 7. No Ctrl+Q to quit

**Result:** only the window's close button quits. Closing that way flushed typed text correctly. Check against Obsidian on Linux before adding a binding; it would go through the close flow in `quitFlush.ts` (RA's area).

## 8. Caret before the H1 in a fresh daily note

**Steps:** with a daily template that starts with `# {{date:dddd, MMMM D}}`, open today's daily note so that it is created.

**Result:** the caret is at the start of the body, so typing lands before the H1. Obsidian appears to do the same; I logged it in case Grove wants to be better here (put the caret at the end of the template).

## 9. `test-round18.mjs` fails on d460e82

`node scripts/test-round18.mjs` fails at "Reading embedded H1 follows the Reading heading size and padding". It fails the same way with or without the RD change. It is not part of `npm test`. Embeds are FW's area.

## 9b. `test-r27a.mjs` fails with Chromium 158 and stops `npm test`

`npm test` stops at `test-r27a.mjs` line 110, "status bar is a right-hand cluster". It fails the same way on d460e82. This machine's Chromium is 158.0.8127.107, installed 2026-12-02.

The status bar is still right-aligned (left edge 935 of 1280, right edge 1280), and the CSS is `justify-content: flex-end` (`src/styles/noteView.css:173`). But Chromium 158 now reports the computed value as `flow-end`, and the test compares the string. The fix would be to accept either value, or to check only the geometry.

I left the test as it is, since it is not RD's. Because `npm test` chains its commands with `&&`, the 61 commands after r27a (and posttest) do not run in a plain `npm test`. I ran them separately; see the notes.

## 9c. Three more tests fail on d460e82 here

These fail in this environment the same way with or without the RD change. I checked each with d460e82's `backlinksView.ts`.

- **`test-r27g.mjs`:** "pills are 13px normal text, padded 8px 12px, with the icon and label on the left". This is probably the same Chromium 158 computed-value change as #9b (`flex-start` read back as `flow-start`).
- **`test-canvas-notes.mjs`:** a page exception, `Failed to resolve module specifier "@codemirror/state"`.
- **`test-math.mjs`:** "KaTeX fonts are loaded from the app itself".

The last two may come from this worktree's `node_modules`, which is a symlink to the OB worktree's, so Vite serves it from outside the app root. They need a run in a worktree with its own install before blaming the app.

## 10–12. Overlaps with open rounds (not touched)

- **BV:** the Bases table shows an owner link as raw `[[...]]`.
- **RP:** the link autocomplete folder hint sits flush against the name, as in `Grove launchNotes/`.
- **PL:** a canvas edge label `low` is cut off.

## What worked (checked in the real app)

- **Daily note:** created from the template in `Daily/2026/12`, with the date, long date and time filled in.
  - Previous and next daily note work across month folders.
  - A calendar click creates the note.
- **New notes in Inbox:**
  - Ctrl+N makes a note in `Inbox` with its title focused.
  - Clicking an unresolved link creates the note in `Inbox` and focuses its body.
  - A New note from a folder's context menu works.
- **Attachments:**
  - A pasted image goes to `Attachments`, and after changing the folder, to `Files/Attach`, which is created.
  - `app.json` is written in Obsidian's format.
  - Dragging an image from the explorer into a note inserts `![[...]]`.
- **Templates:** Insert template works for Weekly, Monthly, and Meeting with `{{title}}`.
- **Files:**
  - Move file works.
  - An explorer drag-move reached disk in 52 ms.
  - A rename through the inline title updated links without a prompt.
- **Editing:**
  - Pasting a URL over a selection makes a markdown link.
  - Link autocomplete, tasks and undo work.
  - A 200 KB paste took 113 ms.
  - Typing in a 1,853-line note took 63 ms from key to pixels, against the 60 ms harness baseline.
- **Finding things:** quick switcher, search, a tag click running a tag search, and the tags pane.
- **Tabs and panes:**
  - Ctrl+W, Ctrl+Shift+T and history work.
  - A split with a canvas and a base table works.
  - The same note in two panes stays in sync.
- **Responsiveness:**
  - The palette, switcher, context menu, more-options menu and settings each open about one frame after the harness baseline.
  - Focus returns to the editor after dialogs.
  - Idle CPU is about 1%.
- **Quit and reopen:** closing with the window's close button saved the typing, and the layout came back on reopen. Item 2 is the exception.

## Not testable here

Dropping a file from outside the app: headless sway has no drag source.
