# S1208 SB notes: fourth real-app day

Branch rebuild/s1208-sb from main b02b993. Findings, ranked, with steps: S1208_SB_FINDINGS.md.

## How the day was run

- App: a dev-URL debug binary, which loads http://localhost:1420. Vite served this worktree, so
  fixes reloaded live in the running app. Check a binary with
  `strings <bin> | grep /assets/index-`: a hit means it embeds its own bundle (RA's did).
- Display: a private headless sway, `WLR_BACKENDS=headless`, with `WAYLAND_DISPLAY` set to its own
  socket under /tmp/grove-s1208-sb-run. GDK_BACKEND=wayland, with DISPLAY, SWAYSOCK and
  HYPRLAND_INSTANCE_SIGNATURE unset. Nothing opened on the user's display.
- Input: a small Python Wayland client (virtual-keyboard and virtual-pointer protocols) that
  refuses any socket but the private one. It reads `click/drag/scroll/key/type` commands from a
  FIFO, and grim takes the screenshots. Scripts and screenshots stayed in
  /tmp/grove-s1208-sb-{tools,shots}. Keys need the literal character (`ctrl+,` not `ctrl+comma`).
- Vault: `node scripts/sb-day-vault.mjs /tmp/grove-s1208-sb-vault 2026-12-10` (committed; refuses
  any directory not under /tmp/grove-s1208-sb-). It is RA's day vault plus `Notes/Weekly digest.md`
  for embeds, callouts, math and footnotes.

## Fixes

1. **Heading jumps land at the top of the view.**
   - `noteEditors.glide(group, pos, y)` and `workspace.jumpTo(selection, y)`. The outline's `jump()`
     passes `"start"`.
   - In `workspace.open`, a jump with `heading` and no `line` uses `y: "start"`, `yMargin: 0`, both
     on the glide path (note already shown) and on the instant path.
   - Jumps by line or match (search results, `line`/`ch`) stay centred, as in Obsidian.
   - `yMargin: 0` matters. The outline's `follow()` marks the last heading at or above the line at
     the top edge, so with CodeMirror's default 5px margin the line above the heading would sit at
     the edge and the outline would mark the previous section again.
2. **Replace row.**
   - `styleSearchPanel` wraps the replace field in the same `.cm-search-input` box as the find
     field. It relabels CodeMirror's buttons "Replace" and "Replace all" and gives them a
     `cm-search-text-button` class (editor.css: normal text colour, interactive background, input
     shadow).
   - The buttons and their handlers are CodeMirror's own, so test-round18's
     `button[name=replace]` and `[name=replaceAll]` clicks are unchanged.
   - `editor:open-search-replace` gets its own `when`: the usual `canEdit`, or focus inside the
     active note's `.cm-search`. Ctrl+H from the find field opens the replace row and moves the
     caret into it; any rebound hotkey works the same way.

Regression test: `scripts/test-s1208-sb.mjs`, in `npm test` after test-s1208-ru. It has 17 checks.
On b02b993 with `CHECK_SOFT=1`, 11 fail:
- heading 445px down, outline on Section 18 or 23;
- Ctrl+H leaves the caret in the find field;
- replace field border 0px;
- labels "replace" and "replace all", in rgb(0, 0, 0).

## Not touched

Overlaps with open rounds are logged in the findings and left alone:
- SA: the footnote marker wrap, in livePreview.ts.
- RZ and RW: the link menu's cut-off hint, in wikilinkComplete.ts and suggest.ts.

Enter on an empty `>` line (finding 3) is left until Obsidian's exact result is known; the
findings say why.

## Checks

All through gheavy, as one queued job (`/tmp/grove-s1208-sb-out/all.sh`):
- tsc;
- the narrow checks: test-s1208-sb, test-round18 (find and replace), test-r27o (outline) and
  test-link-subpaths;
- every `test` and `posttest` command once.

Results (04:10–04:36, then a rerun alone):
- tsc passed, and test-s1208-sb, test-r27o and test-link-subpaths passed.
- 121 of the 124 `test`/`posttest` commands passed, vitest included.
- test-math-typing failed once ("the first command, \frac, is picked") and passed when rerun
  alone: timing.
- **Already failing on b02b993**, with the same first assertion with and without the fixes (each
  run alone on both trees). Not caused by SB; left for their owners:
  - test-r27a: "status bar is a right-hand cluster";
  - test-r27g: "pills are 13px normal text, padded 8px 12px…";
  - test-round18 (not in `npm test`; run as the find-and-replace neighbour): "Reading embedded H1
    follows the Reading heading size and padding". That check comes after all of its find and
    replace checks, which pass.
