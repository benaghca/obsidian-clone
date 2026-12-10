# S1208 FW: fix wave from the real-app day (embed typing, Bases link properties)

Builder: Claude, worktree /mnt/build/grove-s1208-fw, branch rebuild/s1208-fw (from main 180a5b8). A read-only reviewer checks it before merge. Notes file: rebuild/NOTES_S1208_FW.md.

This is a new round in a new worktree. Do not edit, commit to, or check out rebuild/s1208-au, rebuild/s1208-ra, rebuild/s1208-rv, rebuild/s1208-sm or rebuild/s1208-ob. Those rounds are still in review.

## The problems

Both were found while walking a day in the real app. They are daily editing and reading gaps, not extras.

1. Typing into a rendered embed's source lands in the wrong place, in reverse order. From rebuild/NOTES_S1208_AU.md (found on the AU branch, not caused by it, and not checked against main): in Live Preview, with the caret inside an embed's ![[...]] range while the embed is rendered as a widget, typed text lands in the wrong place and in reverse order. Repro: put the caret before the ]] of ![[Nope.pdf]] with End and ArrowLeft, then type |3: the text lands after the line, in the wrong order (![[Nope.pdf]] followed by a newline and 3|). The same happens after the edit button + ArrowRight on a PDF embed (![[Doc.pdf]]3|), and when a typed name completes into an existing file and more is typed (Doc.pdf then |300). Plain [[links]] type correctly, and typing over the selected source works. First confirm it on main 180a5b8. If it does not reproduce on main, say so in the notes and do not invent a fix.

2. A Base table shows link properties as raw text. RA finding 7: the owner column shows [[Ivo Brandt]] instead of a link. Obsidian renders those as links. Files must stay in Obsidian's .base format and Markdown link syntax; do not invent a Grove-only format.

Out of scope for this round (owned by other rounds still in flight): link autocomplete folder-hint spacing and Note#Heading display (RV), note-switch fade and canvas edge label under a card (SM), .obsidian settings (OB), save/merge data loss (RA). Do not change those areas unless your fix strictly requires it; if it does, keep the change minimal and say so in the notes.

## Direction
- Fix the embed typing bug so real keystrokes inside a rendered embed's source insert where the caret is, in order, including |300 width text. Keep the rendered embed looking the same.
- Make link properties in a Base table render as links, the way Obsidian shows them, and make clicking one open the note. Hover should show the usual link preview if other links in Grove do that.
- Smallest change that works.

## Done
- Each fixed bug has a regression test that uses real keyboard events (not setting text) and fails on main 180a5b8.
- The Bases check uses real hover and click on the rendered link.
- Notes: what changed, how it was reproduced, tests, net line change, known gaps.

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
- Test vaults only under `/tmp/grove-s1208-<round>-*`. Never touch `~/Documents/Programming Learning`, `~/Documents/Notes`, `~/Documents/obsidian-backup-2026-10-19`, `/tmp/grove-playground` or `~/grove-compare-vault`.
- Do not open windows on the user's screen. Headless browsers are fine. The real Tauri app may run only inside a private headless compositor: `WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 sway -c /tmp/grove-s1208-<round>-sway.conf` (your own minimal config file) with its own socket. Run the app, `wtype` and `grim` ONLY with `WAYLAND_DISPLAY` set explicitly to that private socket (and `GDK_BACKEND=wayland`, `DISPLAY` unset). Never run `wtype`, `grim` or the app against the user's real session (`wayland-1` or whatever is already set in the environment). Stop your sway and the app when done. If that cannot be made to work, say so in your notes rather than using the real display.
- No system, driver or Hyprland config changes. No sudo. No passwords.
- Commit to your branch only, at each step. Do not push. Do not merge into main. Do not touch other worktrees or branches.
- Keep scratch inside your worktree or your `/tmp/grove-s1208-<round>-*` dirs. Delete nothing outside your own scratch.
- Smallest change that works; reuse existing modules; delete dead code you replace.

## Done when

The "done" list above is met, tests pass, and you have written the notes file (what changed, before/after measurements, tests, net line change, known gaps). Commit, then stop and say DONE in one line. Build this round only.
