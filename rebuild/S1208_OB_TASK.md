# S1208 OB: open an Obsidian vault and it just works

Builder: Claude, worktree `/mnt/build/grove-s1208-ob`, branch `rebuild/s1208-ob` (from main 180a5b8). A read-only reviewer checks it before merge. Notes file: `rebuild/NOTES_S1208_OB.md`.

## The problem
Chris will point Grove at his Obsidian vaults, which stay synced with Obsidian Sync and must keep working in Obsidian. His vaults are vanilla Obsidian (core plugins only). One puts daily notes in `10 - Timestamps` from a daily-note template, new notes in `Inbox`, and attachments in `00 - System/Attachments`; the other uses Inbox, Daily, People, Notes, Templates and Attachments. Grove must pick all of that up with no setup, and never damage `.obsidian/`.

## Direction
- Audit what Grove reads from `.obsidian/` today (app.json, appearance.json, core-plugins.json, daily-notes.json, templates.json, hotkeys.json, bookmarks.json, graph.json, workspace files, page preview, file-recovery settings, etc.) against what vanilla Obsidian writes. Use fixture vaults under `/tmp/grove-s1208-ob-*` that you write yourself from Obsidian's documented formats. Do not read or copy Chris's real vaults.
- Fill the gaps that matter day to day: new-note location, attachment folder, daily-note folder/format/template, template folder, link style (wikilinks vs markdown, shortest path), core plugins on/off, readable line length, spellcheck, default view mode, hotkeys, bookmarks, appearance (light/dark, accent, font size).
- When Grove changes a setting that Obsidian also has, write it back in Obsidian's format so Obsidian sees it, preserving keys Grove does not know. Never rewrite or reformat a `.obsidian` file Grove did not change. Grove-only settings stay in `.grove/`.
- Daily notes must be painless: today's note opens from the ribbon/command/hotkey with the template applied, in the right folder and format.

## Done
- An audit table in the notes (setting, Obsidian file/key, Grove before, Grove after).
- Tests for each read and write-back, including "unknown keys survive" and "untouched files stay byte-identical".
- A real-click test: open the fixture vault, open today's daily note, create a note, paste an image, and check where each file lands.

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
- Test vaults only under `/tmp/grove-s1208-ob-*`. Never touch `~/Documents/Programming Learning`, `~/Documents/Notes`, `~/Documents/obsidian-backup-2026-10-19`, `/tmp/grove-playground` or `~/grove-compare-vault`.
- Do not open windows on the user's screen. Headless browsers are fine. The real Tauri app may run only inside a private headless compositor: `WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 sway -c /tmp/grove-s1208-ob-sway.conf` (your own minimal config file) with its own socket. Run the app, `wtype` and `grim` ONLY with `WAYLAND_DISPLAY` set explicitly to that private socket (and `GDK_BACKEND=wayland`, `DISPLAY` unset). Never run `wtype`, `grim` or the app against the user's real session (`wayland-1` or whatever is already set in the environment). Stop your sway and the app when done. If that cannot be made to work, say so in your notes rather than using the real display.
- No system, driver or Hyprland config changes. No sudo. No passwords.
- Commit to your branch only, at each step. Do not push. Do not merge into main. Do not touch other worktrees or branches.
- Keep scratch inside your worktree or your `/tmp/grove-s1208-ob-*` dirs. Delete nothing outside your own scratch.
- Smallest change that works; reuse existing modules; delete dead code you replace.

## Done when

The "done" list above is met, tests pass, and you have written the notes file (what changed, before/after measurements, tests, net line change, known gaps). Commit, then stop and say DONE in one line. Build this round only.
