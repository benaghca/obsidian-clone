# S1208 AU: make the offline audit pass

Builder: OpenCode, worktree `/mnt/build/grove-s1208-au`, branch `rebuild/s1208-au` (from main 180a5b8). A read-only reviewer checks it before merge. Notes file: `rebuild/NOTES_S1208_AU.md`.

## The problem
`npm run audit:offline` (in `rebuild/app`) fails on main with two findings: `src/editor/embeds.ts` and `src/shell/pane.ts` each create a PDF iframe, and the audit allows frames only in `src/editor/webEmbed.ts`.

## Direction
- Move PDF frame creation into one small shared module (for example next to the existing PDF view code) and allow exactly that module in `scripts/audit-offline.mjs`, keeping the same safety: the frame is attached only after the bytes load, it shows a blob URL, and nothing else can create frames. Do not loosen the audit for anything else.
- No behavior change: PDF embeds in notes and the PDF view look and work the same.
- Small piece: keep the change minimal.

## Done
- `npm run audit:offline` passes (through the gate).
- The PDF embed and PDF view browser tests still pass; add a check that a third file creating an iframe still fails the audit.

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
- Test vaults only under `/tmp/grove-s1208-au-*`. Never touch `~/Documents/Programming Learning`, `~/Documents/Notes`, `~/Documents/obsidian-backup-2026-10-19`, `/tmp/grove-playground` or `~/grove-compare-vault`.
- Do not open windows on the user's screen. Headless browsers are fine. The real Tauri app may run only inside a private headless compositor: `WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 sway -c /tmp/grove-s1208-au-sway.conf` (your own minimal config file) with its own socket. Run the app, `wtype` and `grim` ONLY with `WAYLAND_DISPLAY` set explicitly to that private socket (and `GDK_BACKEND=wayland`, `DISPLAY` unset). Never run `wtype`, `grim` or the app against the user's real session (`wayland-1` or whatever is already set in the environment). Stop your sway and the app when done. If that cannot be made to work, say so in your notes rather than using the real display.
- No system, driver or Hyprland config changes. No sudo. No passwords.
- Commit to your branch only, at each step. Do not push. Do not merge into main. Do not touch other worktrees or branches.
- Keep scratch inside your worktree or your `/tmp/grove-s1208-au-*` dirs. Delete nothing outside your own scratch.
- Smallest change that works; reuse existing modules; delete dead code you replace.

## Done when

The "done" list above is met, tests pass, and you have written the notes file (what changed, before/after measurements, tests, net line change, known gaps). Commit, then stop and say DONE in one line. Build this round only.
