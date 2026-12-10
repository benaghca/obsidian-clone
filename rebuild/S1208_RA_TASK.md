# S1208 RA: a day in the real app (proof + top fixes)

Builder: Claude, worktree `/mnt/build/grove-s1208-ra`, branch `rebuild/s1208-ra` (from main 180a5b8). A read-only reviewer checks it before merge. Notes file: `rebuild/NOTES_S1208_RA.md`. Findings file: `rebuild/S1208_RA_FINDINGS.md`.

## The problem
Grove's features are tested in headless Chromium with a mock backend, but nobody has lived in the real Tauri app (WebKitGTK + the Rust backend) for a full working day. Chris wants to switch to Grove by Friday. We need proof that a normal day works, and the worst problems fixed.

## Direction
- The release binary for main is `/mnt/build/grove-bin/grove-180a5b8` (do not write into `/mnt/build/grove-bin`). Build your own debug or release binary into your own CARGO_TARGET_DIR when you need to test fixes (through the gate).
- Make a test vault under `/tmp/grove-s1208-ra-vault` shaped like Chris's daily vault: folders Inbox, Daily, People, Notes, Templates, Attachments; a `.obsidian/` with daily-notes, templates and app settings pointing at those folders; a daily-note template; a few hundred realistic notes with links, tags, properties, tasks, callouts, tables, code, math, footnotes, images, a canvas and a base. Also try a 5,000-note synthetic vault for speed.
- Run the real app in a private headless sway (see the machine rules) and drive it with real keys and clicks (`wtype`, pointer moves, screenshots with `grim`). Walk a day: open the vault, today's daily note from the template, write a page of notes with real typing (lists, tasks, links with autocomplete, math, a pasted image), switch notes with the quick switcher, search, backlinks, rename a linked note, tabs and a split, open the canvas and the base, close and reopen (layout and cursor restored), an outside edit while open (as Obsidian Sync would do).
- Measure in the real app: cold start, note switch, quick-switcher and search response, typing latency in a long note.
- Write a ranked findings list (crash / data loss / broken daily flow / rough spot / polish), each with steps.
- Then fix, in order, the crashes, data-loss risks and broken daily flows you found, each with a regression test. Other rounds own these areas, so log (don't fix) findings in them: Reading-view and Live Preview spacing/feel (round RV), graph/canvas/switching performance (round SM), reading and writing `.obsidian` settings (round OB), the offline audit (round AU).

## Done
- Findings file written, ranked, with real-app measurements.
- The top crashes, data-loss risks and broken daily flows outside other rounds' areas are fixed with tests, or listed with why not.

## The goal behind this round

Grove has to be usable day to day by Friday, Dec 11, 2026, and feel better than Obsidian: no stutter, instant note switching and search, calm reading and editing, nothing that crashes or loses text. Judge your work by how it feels to use. Any visible hitch is a bug.

## How to test (required)

- Real interaction, not just unit tests: hover, click, right-click, drag and real typing (keyboard events, not setting text) in headless Chromium against the Vite dev/preview server with the mock vault or a test vault, as the existing `rebuild/app/scripts/test-*.mjs` scripts do. Check that hover-only controls appear on hover and work when clicked.
- Menus and popovers must open instantly (no animation delay, no lazy load on first open).
- Files stay in Obsidian's formats (Markdown, YAML front matter, `.canvas` JSON Canvas, `.base`, `.obsidian/*.json`). Never invent a Grove-only format for something Obsidian already stores.
- Every bug you fix gets a regression test that fails on the old code.

## Machine rules (Cloud is shared with other builds; do not overload it)

- Every build or test command (npm test, vitest, tsc, vite build, node scripts/test-*.mjs, cargo build/test/check/clippy, tauri build) runs through the gate, one at a time:
  `~/workspaces/remote/bc-share/grove-1208/gheavy <command>`
  It waits for the shared heavy lock, load under 12 and 6 GB free RAM. Never run these outside the gate, never in the background in parallel, and never start a second one while one is running.
- Prefer the narrowest check while iterating (one test script, one vitest file). Run the full `npm test` once at the end.
- Cargo: always `CARGO_TARGET_DIR=/mnt/build/cargo/<your worktree name>` and `--offline`.
- Timing checks flake under load; rerun a timing failure once alone before blaming your change.
- After a test run, restore tracked screenshots/fixtures it rewrote (`git checkout -- rebuild/round*-shots` etc.).

## Hard limits

- No new crates or npm packages. No Obsidian or Excalidraw code or assets (observing behavior from public docs is fine). No network.
- Test vaults only under `/tmp/grove-s1208-ra-*`. Never touch `~/Documents/Programming Learning`, `~/Documents/Notes`, `~/Documents/obsidian-backup-2026-10-19`, `/tmp/grove-playground` or `~/grove-compare-vault`.
- Do not open windows on the user's screen. Headless browsers are fine. The real Tauri app may run only inside a private headless compositor: `WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 sway -c /tmp/grove-s1208-ra-sway.conf` (your own minimal config file) with its own socket. Run the app, `wtype` and `grim` ONLY with `WAYLAND_DISPLAY` set explicitly to that private socket (and `GDK_BACKEND=wayland`, `DISPLAY` unset). Never run `wtype`, `grim` or the app against the user's real session (`wayland-1` or whatever is already set in the environment). Stop your sway and the app when done. If that cannot be made to work, say so in your notes rather than using the real display.
- No system, driver or Hyprland config changes. No sudo. No passwords.
- Commit to your branch only, at each step. Do not push. Do not merge into main. Do not touch other worktrees or branches.
- Keep scratch inside your worktree or your `/tmp/grove-s1208-ra-*` dirs. Delete nothing outside your own scratch.
- Smallest change that works; reuse existing modules; delete dead code you replace.

## Done when

The "done" list above is met, tests pass, and you have written the notes file (what changed, before/after measurements, tests, net line change, known gaps). Commit, then stop and say DONE in one line. Build this round only.
