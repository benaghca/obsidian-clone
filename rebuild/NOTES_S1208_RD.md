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

### Review r1 fixes (FIX_RD_r1)

**Blocker: reads across a vault switch.** The 400 ms timer gave a refresh queued before a switch a chance to fire after `vaultSwitch` moved the backend root, but before the page reloaded. That refresh read the destination vault and showed its answer on the old page. Reads now belong to the page's vault, using the same two checks `vault.ts` already uses for its list reads: `pageOwnsDisk()` and the backend root captured before the read.

- **`links/backlinks.ts`** (the cache shared by the pane and the status bar):
  - No backend read starts while the page does not own the backend. That covers a sealed switch, and a backend already moved before the reload. The call rejects with `VaultMoved` and caches nothing.
  - A reply that lands after the backend root changed rejects with `VaultMoved`. It is removed from the cache, so a rolled-back switch cannot serve it.
  - The cache is also keyed to the backend root, so a read from one vault is never served under another.
- **`shell/backlinksView.ts`:**
  - A refresh that fires while the page does not own the backend reads nothing, and the pane keeps its list. It looks again every 400 ms. A finished switch reloads the page; a rolled-back one is picked up within 400 ms.
  - A read dropped with `VaultMoved` schedules the same look-again.
  - The unlinked-mentions search has the same guard before the search and after it.
  - On timers: the brief asked to cancel pending timers when a switch starts. There is no switch-start event outside RA's seal code, so a timer that fires inside the window does nothing instead. Its effect is the same: no read and no install. It also recovers after a rollback, which plain cancelling would not.
- **`main.ts`:** the status bar's backlink count is kept, rather than set to 0, when the read is dropped for a switch.

**Should-fix: the note-switch checks.** They now switch notes while an index refresh is waiting out its gap. The test times in the page, from `ws.open` to the list, and requires the list to change in under 250 ms (the gap is 400 ms). Each check reads the current pane, and stays 600 ms afterwards to see that the waiting refresh does not bring back the old note's list.

**Nit: the fixture recipe.** The findings now give the source of all 1,045 backlinks:
- 44 come from RA's generator, as I counted by running RA's original into a scratch folder;
- 1 comes from RD's weekly review;
- 1,000 come from the 500 mention notes, whose exact text is given.

**Nit: integration.** `package.json`'s `test` script appends `test-backlinks-burst.mjs`. Main at 128cd15 appends `test-s1208-pl.mjs` to the same line, so an integration must keep both. I did not integrate main.

### Review r2 fixes (FIX_RD_r2)

**Blocker 1: a native read that answers after a rollback.**
- **The hole:** the backlinks and search commands run against whatever vault the backend has open when they execute. A read sent before a switch could answer with the destination's data. If that answer landed after a rollback restored the old root and lifted the seal, r1's "same root and not sealed" check passed it.
- **Root generation:** `vaultRoot.ts` now has `rootGeneration()`, bumped on every backend root change, so a round trip from A to B and back to A still counts as a change. The new `pageRead(read)` refuses to start while the page does not own the backend, and drops the reply with `VaultMoved` if the generation moved at all meanwhile.
- **Why this is enough:** native open replaces the vault only while the page is sealed. After a successful open, `vaultSwitch` always calls `setBackendRoot` with the destination, so the generation moves. Rollback then calls `setBackendRoot` back to the old root.
- **Who uses it:** the shared backlinks cache (pane and status bar) is keyed to the generation and reads through `pageRead`. So do the unlinked-mentions search, the context-line reads and the Link action's note read.
- **Kept small:** I made no Rust change. `vault.ts` uses the same idea for its list reads, a counter bumped on root change. The save and journal code is untouched.

**Blocker 2: context and Link reads.**
- `noteText` in `sideView.ts` now passes the page's vault to `read_note`, which the native command already checks, so the backend refuses another vault's file. This also covers the search pane's use of `noteText`.
- The backlinks pane reads a context batch through `pageRead`, and keeps either all of it or none of it.
- The Link action reads through `pageRead` with the page's vault. On `VaultMoved` it writes nothing.

**Should-fix: catching up after a rollback, with no endless poll.**
- **Notification:** `vaultRoot.onPageRegainsDisk(hear)` fires, after the current task, when the page owns the backend again after not owning it. That means a rollback: the root is back and the seal is lifted. `saveSeal.ts` reports seal changes to `vaultRoot`; that is three lines, and the seal's behaviour is unchanged. A finished switch reloads the page, and a page that stays sealed never hears anything.
- **Pane:** a dropped read, a blocked refresh, a blocked or dropped unlinked search, or a dropped context batch either refreshes at once (if the page already owns the backend again) or subscribes once for the rollback. The 400 ms poll is gone, so a page left sealed wakes nothing. Hiding the view drops the subscription.
- **Status bar:** `main.ts` refreshes the backlink count whenever ownership comes back.

**Should-fix: tests of native ordering and rollback recovery.** The new case (c) in `test-backlinks-burst.mjs` goes like this:
1. Unlinked mentions and more context are on.
2. A change sends the backlinks read (shared by the pane and status bar), the unlinked search and the context-line reads. The test holds all of them.
3. The switch runs: seal, move to the destination, roll back, unseal.
4. Then the held reads answer with destination data at the same paths: 7 backlinks, a `DESTINATION` search hit, and `DESTINATION` context lines.

Every frame for 2.5 s, the test checks the linked list, the context lines, the unlinked list and the status bar.

| | Result |
|---|---|
| f3d45b7 (r1) | **fails**: destination data shown in all four places; pane stuck at 7, status at "7 backlinks", context lines not this vault's |
| r2 | passes: nothing shown; pane 426, status "426 backlinks", this vault's context lines and unlinked search |

The unit tests are 4 in `links/backlinks.test.ts` (new: a reply sent before the switch that lands after the rollback is dropped and not cached) and 3 in the new `vaultRoot.test.ts` (the generation round trip, `pageRead`, and the regain notification on rollback but not on a finished switch). Full vitest: 136 files, 2,068 tests pass.

**Real app (private headless sway, r2 code):**
- **Rename:** the 1,045-backlink rename took 505 ms on disk with the pane open.
- **Switch, day vault → vault2:** `/tmp/grove-s1208-rd-vault2` has the same `People/Ben Ortiz.md` path with 3 different backlinks. The switch worked.
- **Switch, vault2 → day vault:** I watched the pane and status bar every 16 ms on average while switching back from vault2 with `Ben Ortiz` open.
  - The old page showed vault2's 3 backlinks for 8 frames, then reloaded.
  - The new page briefly showed "No backlinks found." (its own first paint), then 1,045.
  - The old page never showed the destination's answers.
- **Not done:** a rollback cannot be forced from the UI, so the rollback path is checked only in headless Chromium, as above.

**Nit (integration).** When merging with local main 2f615c1, keep every test command from both sides: main adds `test-embed-typing`, `test-s1208-pl` and `test-link-display`; RD adds `test-backlinks-burst`. I did not integrate main.

### Review r3 fixes (FIX_RD_r3)

**Blocker: peer windows.**
- **The hole:** every window shares one native vault, but r2's generation lived in each page and moved only on that page's own root changes. A peer window does not change its root during another window's switch; it only seals on BARRIER and unseals on THAW. So in a peer, a read sent before BARRIER, run while the shared backend served B, and answered after THAW looked current.
- **The fix:** the generation now also moves on every seal and unseal. `saveSeal` already reports both to `vaultRoot` (r2), and the reported callback now bumps the generation. The seal's own behaviour and timing are unchanged.
- **Effect on a peer:** its BARRIER and THAW are two changes, so `pageRead` drops such a reply. The shared backlinks cache, which is keyed to the generation, cannot hand the pending entry to the pane or status bar after THAW.
- **Effect on the initiating window:** nothing new. It seals before the native open anyway.
- **Not done:** I made no Rust change. Reads sent before BARRIER and answered before the native open are dropped too, which is conservative. The page refreshes after THAW.

**Should-fix: duplicate refreshes after a rollback.**
- Reads dropped after the page owns its vault again now share one zero-delay recovery timer. The rollback listener goes through the same timer.
- A drop that a refresh in the current generation already covers schedules nothing.
- Any refresh cancels a queued recovery, and hiding the view clears it.

**Should-fix: peer-ordering test.** The new case (d) in `test-backlinks-burst.mjs` runs as follows:
1. The page's backlinks, unlinked-search and context reads are held at BARRIER.
2. This window seals; its root marker never moves.
3. The mock backend really opens B, with B's text written at the same paths. The held reads then run against B.
   - The backlinks and search answers contain B's `DESTINATION` text.
   - The backend refuses the context reads, which carry this window's vault, so the expected-vault binding is now exercised.
4. A is restored, the window unseals (THAW), and B's answers are delivered.
5. Every frame for 2.5 s, the test checks the linked list, context lines and unlinked list. The pane and status bar must come back to this vault's 427.
6. A distinctive home unlinked mention (`Plain HOMEVAULT words about Burst target.`) is seeded, and both (c) and (d) assert that exact row, not just any section text.

| | Result |
|---|---|
| de6fcdb (r2) | **fails**: B's answers shown in the linked list and the unlinked list; pane and status bar left at B's 426 |
| r3 | passes all 7 peer checks: nothing from B shown; 427 and "427 backlinks"; own context lines; own unlinked row |

On de6fcdb, the peer's context check passes, because r2's expected-vault binding already makes the backend refuse B's text.

**Unit tests:**
- `vaultRoot.test.ts`: a peer's seal cycle is a new generation and drops the reply.
- `links/backlinks.test.ts`: a reply sent before BARRIER that lands after THAW is dropped and not cached.
- Full vitest: 136 files, 2,070 tests.

**Nit (integration with local main fafea20, not done):**
- `package.json` `test` keeps RD's `test-backlinks-burst` and main's `test-link-display`, `test-embed-typing`, `test-s1208-pl`, `test-ra-day`, `test-close-freeze` and `test-link-switch-guard`.
- `main.ts` keeps RD's `onPageRegainsDisk` and `VaultMoved` imports, and RA's `setConflictCopier` and link-update imports.
- The Link action in `backlinksView.ts` keeps RA's base-text argument to `updateNoteText`.

### Review r4 fixes (FIX_RD_r4)

**Blocker: an abort before sealing dropped a valid count.**
- **The cause:** when a peer refuses or times out at BARRIER, the initiator calls `unseal` before it ever sealed. `unsealWrites()` reports that no-op, and since r3 every report moved the generation. So a valid in-flight backlink count was dropped although the backend never left A. No regain event followed, so with the pane hidden the status bar kept an older count.
- **The fix in `vaultRoot.ts`:** the generation moves only when the seal really changes state. `vaultRoot` remembers the last seal state, so a seal or unseal that finds the page already in that state is ignored. A real BARRIER/THAW cycle still counts as two changes, so the peer fix stands.
- **Backstop in `main.ts`:** if a count read is dropped while the page owns its vault, the status bar asks once more (one coalesced zero-delay timer), as the pane already did since r3.

**Should-fix: a sharper peer test.** In case (d), B's `Burst/Mention 1.md` now has five links where A has two. That makes B's count 430, unlike A's 426 before the change and 427 after.
- **Distinct B payloads:** the test asserts each one separately. The backlinks answer has 430 entries with B's `DESTINATION 5 [[Burst target]]` line. The search answer has B's `Burst plain.md` text.
- **Frame loop:** it now also checks the status bar (`430 backlinks`) and the pane count, alongside the linked, context and unlinked text.
- **Home row:** the distinctive home unlinked row is still asserted exactly in both (c) and (d).

**New case (e): abort before sealing.** The right sidebar is hidden, so only the status bar reads.
1. A change sends a count read, which the test holds.
2. The page is unsealed without having been sealed, as an initiator does when a peer refuses BARRIER.
3. The held read gets its real answer from this vault.
4. The status bar must show the new count (428).

**Unit tests:**
- `vaultRoot.test.ts`: an unseal while unsealed keeps the generation, and a real seal/unseal still counts twice, even with a repeated seal.
- `links/backlinks.test.ts`: a valid read survives an abort before sealing, and stays cached.

**Results:**

| | Result |
|---|---|
| 0fc0071 (r3) | **fails** case (e): the status bar stays at "427 backlinks" after the abort |
| r4 | passes all 27 checks: (e) shows "428 backlinks"; in (d), B's 430 is never shown and the peer ends on 427 |

`tsc` is clean, and all 2,072 unit tests pass.

**Nit (integration with fafea20, not done):** keep both sides. `package.json` keeps RD's `test-backlinks-burst` and main's `test-link-display`, `test-embed-typing`, `test-s1208-pl`, `test-ra-day`, `test-close-freeze` and `test-link-switch-guard`. `main.ts` keeps RD's `onPageRegainsDisk`, `pageOwnsDisk` and `VaultMoved` imports, and main's conflict-copy and link-update imports. The Link action keeps main's closed-note base-text argument.

## Measurements in the real app

The vault was the same in every run: `People/Ben Ortiz` with 1,045 backlinks from 500 notes. The rename went through the inline title. The time is from Enter until every one of the 500 notes on disk has the new link.

| | Backlinks pane | Rename on disk | Pane rebuilds |
|---|---|---|---|
| d460e82 | open | 53,132 ms (52,719 ms on a second run) | 847 |
| d460e82 | sidebar closed | 1,164 ms | n/a |
| RD | open | 631 ms (to `Ben Ortiz`), 430 ms (to `Ben Ortiz-Lee`) | a few |

After the fixed rename, the pane settled on 1,045 entries showing the new name, and the palette opened normally.

## Tests

### New: `scripts/test-backlinks-burst.mjs` (181 lines, added to `npm test`)

The test runs in headless Chromium against the mock vault:
1. It creates a target note and 300 notes that link it.
2. It opens the pane with a real click on the status bar's backlink count.
3. It fires 120 link-index refreshes 15 ms apart, each adding one backlink.

It checks that:
- the pane shows the final count;
- it rebuilt only a few times a second, not per refresh;
- switching to a note with no backlinks, while a refresh waits out its gap, empties the list in under 250 ms and keeps it empty (r1);
- switching back the same way shows the full list in under 250 ms, read from the current pane (r1);
- a single later change still shows;
- across a vault switch (r1): a reply that lands after the backend moved is not shown; a refresh waiting when the backend moves reads nothing from the destination; the pane keeps this vault's list during the switch; and after a rollback it catches up both times.

| | Result |
|---|---|
| d460e82 | **fails**: 240 rebuilds for 120 refreshes; a reply after the backend moved is shown (423 during the switch) |
| 451f7c0 (RD r0) | **fails** 3 checks: the late reply is shown (423); the waiting refresh reads `/tmp/grove-s1208-rd-destination-vault`; the pane shows the destination's 425 during the switch |
| RD r1 | passes: 5 rebuilds in 1,855 ms, longest frame gap 17 ms; note switches in 13 ms and 47 ms; no read during the switch, and a catch-up after the rollback |

On d460e82 the waiting-refresh check passes only because there was no timer: the read went out at once, before the switch.

### New unit tests: `src/links/backlinks.test.ts` (+3 tests, 5 in the file)

- No read starts while the page is sealed, or while the backend has moved off the page's vault. A rollback reads again.
- A reply that lands after the move rejects and is not cached; a rolled-back switch reads afresh.
- A cached read from one backend vault is not served once the backend is another.

They use `VaultMoved`, which 451f7c0 does not have, so they cannot pass there; I did not run them against it. The browser test above is the one checked on both revisions.

### Narrow checks

- The backlinks-pane tests `test-r27l`, `r27m`, `r27n`, `r27o`, `r27p`, `r27q` and `r27r` all pass.
- `test-round18.mjs` (not in `npm test`) fails at "Reading embedded H1 follows the Reading heading size and padding". It fails the same way with d460e82's `backlinksView.ts`, so it is not caused by this change. It is logged for FW as findings #9.
- `tsc --noEmit` is clean.
- r1: `vitest run src/links/backlinks.test.ts` gives 5 of 5.

### Full `npm test`

**Result:** `npm test` stops at command 39 of 100, `test-r27a.mjs`, "status bar is a right-hand cluster". It fails the same way on d460e82.

**Cause:** this machine's Chromium 158 reports `justify-content: flex-end` as `flow-end`, while the layout itself is right. See findings #9b.

**First 38 commands:** all passed (1,463 PASS lines).

**r4 rerun:** all 100 `test` commands and the 12 posttest commands, one by one in one gheavy job.
- 108 of 112 passed, including vitest (2,072 tests) and `test-backlinks-burst.mjs` (27 checks).
- The only failures were the 4 base ones (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`).

**r3 rerun:** all 100 `test` commands and the 12 posttest commands, one by one in one gheavy job.
- 108 of 112 passed, including vitest (2,070 tests) and `test-backlinks-burst.mjs` (24 checks, the peer case included).
- The only failures were the 4 base ones (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`).

**r2 rerun:** I ran all 100 `test` commands and the 12 posttest commands one by one in one gheavy job, continuing past failures.
- 107 of 112 passed, including vitest (2,068 tests) and `test-backlinks-burst.mjs`: 5 rebuilds, and nothing from the destination shown in the rollback window.
- The same 4 base failures failed again (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`).
- `test-r22-bugs` also failed once, with a headless "Document is not focused" clipboard error. Rerun alone, it passed (26 checks).

**r1 rerun:** after the r1 fixes, I ran all 100 `test` commands and the 12 posttest commands one by one in a single gheavy job, continuing past failures.
- 108 of 112 passed. That includes `vitest run` (all unit tests) and `test-backlinks-burst.mjs`: 5 rebuilds, and every switch-window check.
- The same 4 failed, each a failure that d460e82 has too: `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math` (findings #9b and #9c).

**r0, remaining 61 commands and the 12 posttest commands:** run one by one in a single gheavy job, continuing past failures.
- 70 of 73 passed, including `test-backlinks-burst.mjs` (5 rebuilds for 120 refreshes).
- 3 failed: `test-r27g`, `test-canvas-notes` and `test-math`. Each fails identically with d460e82's `backlinksView.ts`. See findings #9c.

## Net line change (against d460e82, after r4)

| File | Change |
|---|---|
| `src/shell/backlinksView.ts` | +112 / −13 |
| `src/vaultRoot.ts` | +78 / −1 |
| `src/links/backlinks.ts` | +12 / −4 |
| `src/main.ts` | +12 / −3 |
| `src/saveSeal.ts` | +3 / −1 |
| `src/shell/sideView.ts` | +3 / −1 |
| `src/links/backlinks.test.ts` | +107 / −2 |
| `src/vaultRoot.test.ts` | +85 (new) |
| `scripts/test-backlinks-burst.mjs` | +402 (new) |
| `package.json` | one test command added |
| Notes and findings | docs only |

## Known gaps

- **Refresh delay:** with the pane open, a link added in another note now shows up to 400 ms later than before, plus the read. A note switch is still immediate.
- **Other views:** I did not change the under-note backlinks (`main.ts:291`), the outgoing-links pane or the status bar count. They did not show up in the rename measurement: with the right sidebar closed, the rename took 1.2 s on d460e82.
- **Not fixed in RD:** findings #2 to #12. #2 is already fixed on RA's branch. The others are logged with steps.
- **Hot reload:** while the app ran on Vite during the day, a hot reload of `backlinksView.ts` once left the quick switcher open with keys still going to the editor. It did not happen after a clean restart, and I don't count it as a product bug. I re-measured after a clean restart.
- **Vault switch in the real app:** in r2 I ran real two-vault switches in the Tauri app (see the r2 section). A rollback after native open cannot be triggered from the UI, so that path is covered by the headless-browser test, which drives `vaultRoot` and `saveSeal` in the same order `vaultSwitch` does.
- **Backlinks and search commands:** these still carry no vault identity to the backend. The page drops their replies by generation instead. If another consumer ever needs these commands across a switch, binding them in Rust, as `read_note` is, would be the stronger fix.
- **External drops:** dropping a file from outside the app could not be tested, since headless sway has no drag source.
