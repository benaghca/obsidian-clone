# S1208 RD notes: a second day in the real app

Branch rebuild/s1208-rd, from local main d460e82. The ranked findings are in `rebuild/S1208_RD_FINDINGS.md`.

## How the day was run

- **App:** the real Tauri debug build (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-rd`), loading this worktree's Vite on port 1420.
- **Display:** a private headless sway (`WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1`, its own config and socket under `/tmp/grove-s1208-rd-run.*`). The app, `grim` and `wl-copy` ran only with `WAYLAND_DISPLAY` set to that socket, `GDK_BACKEND=wayland` and `DISPLAY` unset. Nothing ran on the user's display.
- **Input:** RA's Wayland virtual pointer and keyboard driver with a real US keymap (`xkbcli compile-keymap --layout us`). I added a `mark` command, so each batch of keys is known to be delivered before a screenshot or timing.
- **Timing:** grim region polling. Key to pixels through the harness alone measures about 60 ms.
- **Vault:** `/tmp/grove-s1208-rd-vault`, RA's day vault adapted to:
  - daily notes in `YYYY/MM/YYYY-MM-DD` from a template;
  - an `Inbox` folder for new notes;
  - a configured attachments folder;
  - Weekly and Monthly Review templates and notes;
  - people, projects, a canvas and a base;
  - 500 mention notes for the rename load.
- **Flows:** the day covered the daily note, Inbox notes, pasted and dragged attachments, reviews, links, tags, search, the switcher, tabs and splits, a canvas, a base, and quit and reopen. See "What worked" in the findings.

## What changed

### Backlinks pane: one rebuild per burst, not two per written note (findings #1)

**File:** `src/shell/backlinksView.ts` (+44 / −5).

**Before:** every `links` or `files` workspace change called `refresh()`, which:
- cleared the render key;
- rebuilt the whole linked list with the old entries;
- read the backlinks;
- rebuilt it again.

A rename's link update refreshes the link index once per note it writes. So a rename of a note with 1,045 backlinks caused 847 list rebuilds, which is about 20 s of main-thread work. I counted it on screen in the real app with temporary counters, since removed. The link update's own writes were starved: 53 s instead of about 1 s.

**After:**
- **`indexChanged()`:** an index or file-list change starts at most one refresh every 400 ms (`INDEX_REFRESH_GAP`). While a read is running, one more refresh is queued after it.
- **Same note:** a refresh keeps the shown list until the new read is in, then rebuilds once. The rebuild is forced, because the entries are new.
- **Note switches:** `show` and `pane` changes are unchanged. They still refresh at once, and a different note's list is cleared straight away.
- **Hiding the view:** this drops a pending timer and the queued state.

**Why 400 ms:** during a burst the pane still visibly follows, a few updates a second. A single change shows within 400 ms plus the read.

I reused the existing render-key skip (`renderLinked`) and the shared `noteBacklinks` cache. No new module.

## Measurements in the real app

The vault was the same in every run: `People/Ben Ortiz` with 1,045 backlinks from 500 notes. The rename went through the inline title. The time is from Enter until every one of the 500 notes on disk has the new link.

| | Backlinks pane | Rename on disk | Pane rebuilds |
|---|---|---|---|
| d460e82 | open | 53,132 ms (52,719 ms on a second run) | 847 |
| d460e82 | sidebar closed | 1,164 ms | n/a |
| RD | open | 631 ms (to `Ben Ortiz`), 430 ms (to `Ben Ortiz-Lee`) | a few |

After the fixed rename, the pane settled on 1,045 entries showing the new name, and the palette opened normally.

## Tests

### New: `scripts/test-backlinks-burst.mjs` (89 lines, added to `npm test`)

The test runs in headless Chromium against the mock vault:
1. It creates a target note and 300 notes that link it.
2. It opens the pane with a real click on the status bar's backlink count.
3. It fires 120 link-index refreshes 15 ms apart, each adding one backlink.

It checks that:
- the pane shows the final count;
- it rebuilt only a few times a second, not per refresh;
- switching to a note with no backlinks empties the list at once;
- switching back shows the full list;
- a single later change still shows.

| | Result |
|---|---|
| d460e82 | **fails**: 240 rebuilds for 120 refreshes in 4,181 ms |
| RD | passes: 5 rebuilds in 1,876 ms; the longest frame gap was 17 ms |

### Narrow checks

- The backlinks-pane tests `test-r27l`, `r27m`, `r27n`, `r27o`, `r27p`, `r27q` and `r27r` all pass.
- `test-round18.mjs` (not in `npm test`) fails at "Reading embedded H1 follows the Reading heading size and padding". It fails the same way with d460e82's `backlinksView.ts`, so it is not caused by this change. It is logged for FW as findings #9.
- `tsc --noEmit` is clean.

### Full `npm test`

**Result:** `npm test` stops at command 39 of 100, `test-r27a.mjs`, "status bar is a right-hand cluster". It fails the same way on d460e82.

**Cause:** this machine's Chromium 158 reports `justify-content: flex-end` as `flow-end`, while the layout itself is right. See findings #9b.

**First 38 commands:** all passed (1,463 PASS lines).

**Remaining 61 commands and the 12 posttest commands:** run one by one in a single gheavy job, continuing past failures.
- 70 of 73 passed, including `test-backlinks-burst.mjs` (5 rebuilds for 120 refreshes).
- 3 failed: `test-r27g`, `test-canvas-notes` and `test-math`. Each fails identically with d460e82's `backlinksView.ts`. See findings #9c.

## Net line change

| File | Change |
|---|---|
| `src/shell/backlinksView.ts` | +44 / −5 |
| `scripts/test-backlinks-burst.mjs` | +89 (new) |
| `package.json` | one test command added |
| Notes and findings | docs only |

## Known gaps

- **Refresh delay:** with the pane open, a link added in another note now shows up to 400 ms later than before, plus the read. A note switch is still immediate.
- **Other views:** I did not change the under-note backlinks (`main.ts:291`), the outgoing-links pane or the status bar count. They did not show up in the rename measurement: with the right sidebar closed, the rename took 1.2 s on d460e82.
- **Not fixed in RD:** findings #2 to #12. #2 is already fixed on RA's branch. The others are logged with steps.
- **Hot reload:** while the app ran on Vite during the day, a hot reload of `backlinksView.ts` once left the quick switcher open with keys still going to the editor. It did not happen after a clean restart, and I don't count it as a product bug. I re-measured after a clean restart.
- **External drops:** dropping a file from outside the app could not be tested, since headless sway has no drag source.
