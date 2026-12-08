# S1208 RA notes: a day in the real app (proof + top fixes)

Branch `rebuild/s1208-ra` from main 180a5b8. The ranked findings and every measurement are in `rebuild/S1208_RA_FINDINGS.md`.

## What was done

1. **The real app, headless and private.**
   - Main's release binary ran in its own headless sway (`/tmp/grove-s1208-ra-sway.conf`), with its own runtime, config, data and cache dirs and its own D-Bus session.
   - Nothing touched the user's session. Every command that talks to the compositor got `WAYLAND_DISPLAY` set to an absolute socket path under `/tmp/grove-s1208-ra-run`.
   - `wtype` could not drive it: its per-call keymap gives wrong `event.code` values and drops the first key. So the round adds `scripts/ra-day/vinput.py`, a virtual pointer and keyboard (US xkb keymap) written against the Wayland wire protocol with the stdlib only. It also adds `scripts/ra-day/measure.py`, which times actions by screen pixels.
2. **A daily-driver test vault** (`scripts/ra-day-vault.mjs`, ~300 notes shaped like Chris's vault) and the 5,000-note synthetic vault.
3. **The day:**
   - open the vault, and open today's daily note from the template;
   - write a page with real typing: text, lists, tasks, link autocomplete, inline and block math, a pasted image;
   - the quick switcher, search, backlinks, and renaming a note that 45 files link to;
   - tabs and a split, the canvas (a new card) and the base;
   - close and reopen;
   - an outside edit to a clean note and to one being typed in;
   - the same speed checks on the 5k vault.
4. **The fixes,** in order of harm. Each has a regression test that fails on main's code (checked by `scripts/ra-day/verify.sh old`).

## What changed

| Fix | Files | Test |
|---|---|---|
| A Sync or outside write that lands while you type is merged into the unsaved text, not overwritten. The editor now remembers each note's last on-disk text and maps the outside change past the local edits. | `src/noteEditors.ts` | `src/reloadPlace.test.ts` (4 new cases, 1 replaced); `scripts/test-ra-day.mjs` part 2; `saveLoss.test.ts` and `readOrdering.test.ts` updated from "dropped" to "merged" |
| A canvas, base or drawing drawn in a pane that is not active no longer takes focus, which used to make that pane the active one after a restart. | `src/shell/pane.ts` | `scripts/test-ra-day.mjs` part 1 (canvas and base) |
| Closing the window remembers the workspace first (carets, scroll, panes); a Tauri close gives no `beforeunload`, so a caret moved since the last tab change was lost. | `src/quitFlush.ts`, `src/main.ts` | `src/saveLoss.test.ts` |
| Typing `$$` on the line above a block's own closing `$$` steps onto it instead of leaving a stray `$$`. | `src/editor/mathPair.ts` | `src/editor/mathPair.test.ts`; `scripts/test-ra-day.mjs` part 3 |
| Hotkeys fall back to the physical key only when the layout gives no Latin letter or digit, so AZERTY's Ctrl+Z no longer closes the tab. | `src/commands.ts` | `src/commands.test.ts` |

`scripts/test-ra-day.mjs` is added to `npm test`.

## Measurements

Real app, main 180a5b8, headless sway; times include ~30–50 ms of harness. The full table is in the findings file.

- Cold start: 0.6–0.8 s to a settled window (day vault). On the 5k vault, under load 19, the note was drawn by ~1.1–1.4 s.
- Palette and switcher open in 31–47 ms. Note switch: first paint 49–84 ms, settled ~160 ms (a deliberate fade).
- Search: results follow each keystroke. On 5k with 2,691 hits, the list settled ~1.2 s after the last key (load 26).
- A key reaches the screen in the same time (~50–60 ms incl. harness) at the end or the top of a 1,853-line note as in a 5-line one.

Before and after for the fixes (behaviour, not speed):
- Sync during typing: the synced line was lost on disk; now both are kept.
- Restart with [note | canvas]: the keys went nowhere; now they reach the note.
- Close and reopen after moving the caret: it came back at the last tab change; now it comes back where it was.
- `$$`…`$$`: left a stray `$$`; now it closes cleanly.

## Checked in the real app with the fixed build

A debug Tauri build of this branch went into `/mnt/build/cargo/grove-s1208-ra`, through the gate and `--offline`. In the private sway:

- [Compost | Week board] with the note's pane active, then quit and reopen: the note's pane stayed active (Backlinks showed Compost) and a typed key landed in the note.
- Moving the caret, then quit and reopen: the caret came back where it was. Before, the saved `sel` stayed at the body start; now it was 284 (a table cell) and, in a second run, the clicked line.
- Typing at 60 ms a key while an outside atomic replace added a line: both the synced line and the typing were on disk.
- `$$`, Enter, `a^2 + b^2`, Enter, `$$`: one clean block.

## Tests run

All through the gate, one at a time.

- **`scripts/ra-day/verify.sh all`:**
  - tsc is clean.
  - vitest on the touched files: 9 files, 196 tests, plus `saveLoss.test.ts`' new case (27 tests).
  - `scripts/test-ra-day.mjs` passes (14 checks).
  - Each regression test fails against main's version of the file it covers:
    - `pane.ts`: the note pane was not active after the restore (was 1).
    - `noteEditors.ts`: 'disk typed' instead of 'outside typed'.
    - `mathPair.ts`: the stray `$$`.
    - `commands.ts`: AZERTY Ctrl+Z ran Close.
    - `quitFlush.ts`: no remember before destroy.
- **Full `npm test` + `posttest`:** everything passes except two checks that fail identically with main's sources swapped in, so they fail on main 180a5b8 already and were not caused by this round:
  - `test-r27a.mjs` "status bar is a right-hand cluster";
  - `test-r27g.mjs` "pills are 13px normal text, padded 8px 12px".

  `npm test` stops at the first failure, so the chain after each of them was run on its own. `test-bases-list.mjs` failed once on its 10k-row scroll timing under load (p95 16.8 ms, max 83.2) and passed when rerun alone.
- Tracked screenshots that the runs rewrote were restored with `git checkout -- rebuild/round*-shots`.
- **Debug Tauri build:** `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-ra npx tauri build --debug --no-bundle -- --offline`, built clean.

## Net line change (main..branch, rebuild/app)

| Area | Change |
|---|---|
| App code | +104 / −18 (`noteEditors.ts` +50/−11, `mathPair.ts` +35, `quitFlush.ts` +9/−2, `commands.ts` +4/−1, `pane.ts` +4/−2, `main.ts` +2/−2) |
| Tests | +226 / −7 (`test-ra-day.mjs` new; `reloadPlace`, `mathPair`, `commands` and `saveLoss` tests added; `readOrdering` and `saveLoss` updated) |
| Harness | +600 (`ra-day-vault.mjs`, `ra-day/vinput.py`, `ra-day/measure.py`, `ra-day/verify.sh`) |

Plus this file and `S1208_RA_FINDINGS.md`.

## Known gaps

- **Write race:** if Grove's own write is already in flight when an outside write lands, and Grove's lands second, the outside text is still overwritten. Closing it needs a compare-and-swap write in the Rust backend; the `expected` disk version used by file recovery could carry it. The window shrank from the whole typing burst to one write.
- **Overlapping edits:** when both sides edit the same words, the merge keeps both sides' new characters next to each other (e.g. "Meet at 91"). Nothing is lost, but nothing marks the conflict either.
- **Pre-existing on main:** `test-r27a` and `test-r27g` fail (status-bar and empty-tab pill style checks). Not touched here.
- **Logged for other rounds, not fixed:**
  - OB: `alwaysUpdateLinks` is not read from `.obsidian/app.json`.
  - RV: the folder hint in link autocomplete has no gap; `Note#Heading` links are shown raw.
  - SM: the switch fade; the canvas edge label hidden under a card.
  - Bases: link properties show as raw text.
- **No GPU path:** the headless sway had no DRM device, so WebKit painted without DMA-BUF. Paint numbers on a real session should be the same or better.
