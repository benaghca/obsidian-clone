# S1208 RP: link menu folder line, "Note > Heading" links

Branch `rebuild/s1208-rp` from local main 8038b29. This round covers the polish findings 9 and 11 from RA (`S1208_RA_FINDINGS.md`).

Commits:
- `13d1e30`: the link menu puts a note's folder on its own line;
- `4314547`: links to a heading or block read "Note > Heading" in Live Preview and Reading view;
- `2e96dff`: tests (`test-link-display.mjs`, `real-app-links.sh`, and the test added to `npm test`);
- then this notes commit.

## Both findings confirmed in the real app first

I ran the release app (built from this tree, loading the page from Vite) in a private headless sway, using `WLR_BACKENDS=headless`, its own `XDG_RUNTIME_DIR` and socket, and `DISPLAY` unset. Keys came from wtype and screenshots from grim. The script is `scripts/real-app-links.sh`. I ran it against the old frontend (8038b29's three files checked out) and then the new one:

| | 8038b29 | this round |
|---|---|---|
| `[[Ada` menu, note in `People/` | `Ada ParkPeople/` on one line | `Ada Park`, with `People/` on a smaller line under it |
| `[[Tax prep#Plan]]`, Live Preview | `Tax prep#Plan` | `Tax prep > Plan` |
| `[[Tax prep#^abc]]` | `Tax prep#^abc` | `Tax prep > ^abc` |
| `[[#Local]]` (this note's heading) | `#Local` | `Local` |
| `[[Tax prep#Plan\|the plan]]` | `the plan` | `the plan` (unchanged) |
| Reading view (Ctrl+E) | as Live Preview | `Tax prep > Plan` etc. |
| `Links.md` on disk after viewing both modes | unchanged | unchanged |

Two script problems came up while setting this up:
- A Ctrl+End typed as text sent Ctrl+E, Ctrl+N and Ctrl+D. The script now sends the End key itself.
- When a wtype call exits, its virtual keyboard goes away and the window loses focus, which closes the menu. The typing now ends with a pause that keeps it connected while the screenshot is taken.

## 9: the folder on its own line

`wikilinkComplete.ts` gives a note option that has a folder an extra class, `mod-in-folder`, through the `optionClass` that CodeMirror already calls when it builds a row. In CSS, that row stacks the name and the folder: the folder is in the smaller muted text, cut off with an ellipsis when too long, and the row is 47px tall like the alias rows. A note at the root stays one line (31.5px).

There are no new elements, no measuring and no extra work while the menu opens or filters. Timing from each real key to the first frame whose menu shows that key's query, for `[[`, `A`, `d`, `a`:
- before: 33, 9, 11, 11 ms;
- after: 18, 10, 11, 12 ms.

Both are within a frame or two (the test's limit is 50ms). *Review r1: this timer could stop before the menu was on screen; the numbers measured with the corrected timer are in the review round 1 section below.*

## 11: "Note > Heading"

In `decorateWikiLink` (`livePreview.ts`), a link with no alias draws each `#` and the spaces around it as " > ":
- The " > " is a small replace widget inside the link's own mark span. That span carries `data-href`, so a click on the " > " follows the link and a Ctrl+hover on it previews the note. The widget passes events on to the editor.
- A link to a heading in the same note (`[[#Local]]`) has nothing before its `#`, so the `#` is hidden and the link reads "Local". This matches how the Properties block already labels such links.
- Other cases:
  - `[[Note#A#B]]` reads "Note > A > B";
  - `[[Note # Plan]]` reads "Note > Plan";
  - a trailing `#` is hidden.
- An alias shows only the alias, as before.

Only the drawing changes:
- The document and the file keep `[[Tax prep#Plan]]`, and the link target (`data-href`) is unchanged.
- With the caret in the link, the source shows as before.
- Reading view, table cells and embedded notes draw through the same function, so they match.
- Note embeds (`![[Tax prep#Plan]]`) still show the section.

## Tests

`scripts/test-link-display.mjs` runs in headless Chromium with real key events, mouse clicks and Ctrl+hover. It has 26 checks, and 14 of them fail on 8038b29:
- the folder line's position;
- five link texts (all but the alias), in Live Preview and in Reading view;
- the table cell, in both modes;
- the " > " being inside the link.

The checks that also pass on 8038b29 are:
- a root note stays one line;
- menu timing;
- a click on the folder line inserts `[[Ada Park]]` and leaves that note unchanged;
- the alias;
- the embed still shows the section.

On the new code only (they need the " > "), these pass:
- the caret in the link shows its source;
- Ctrl+hover on the " > " previews "Plan body text";
- a click on the " > " opens `Tax prep.md` at `## Plan`;
- the note on disk and in the editor stays `[[Tax prep#Plan]]`.

`scripts/real-app-links.sh` is the real-app check above.

### Whole suite (gated, one command at a time)

At `2e96dff`:
- `tsc --noEmit` is clean.
- Every command of `npm test` and `posttest` runs one by one, vitest included: 110 of 112 pass.
- The two failures are `test-r27a` ("status bar is a right-hand cluster") and `test-r27g` ("pills are 13px…"). They also failed on main in round RV and don't touch links or the editor.
- Tracked screenshots were restored after the run.

## Net line change against 8038b29

- App code and CSS: 3 files, +42 −1.
- Tests and scripts: `test-link-display.mjs` (176 lines), `real-app-links.sh` (80), and one entry in `package.json`'s test script.

## Known gaps

- Obsidian isn't on this machine, so its exact text for `[[#Heading]]` and `[[Note#^id]]` isn't checked against Obsidian. They follow the "Note > Heading" form in the brief and what the Properties block already shows.
- ~~The sway session has no pointer, so hover and click on links are tested in headless Chromium; the real app was keyboard only.~~ Fixed in review round 1: a virtual pointer in the private sway.
- Seen and not changed (out of scope): the embedded section shows its block ID (`Plan body text. ^abc`). Obsidian hides block IDs in rendered text.
- The missing-note embed box and the canvas card title keep their own wording. Canvas already uses "›" for a file card's subpath.

## Review round 1 (VERDICT: FAIL at 54280e4): fixes

Commits: `5567743` (real-app pointer), `d3f458b` (test-link-display), then this notes commit. App code is unchanged since 54280e4. Only the tests and the real-app scripts changed: 4 files, +226 −21.

### Blocker: hover and click in the real app

- **Why there was no pointer.** The private sway runs the headless backend with no input devices, so its seat has no pointer. I first tried sway's own seat cursor (`swaymsg seat seat0 cursor set/press/release`). It moves sway's cursor, but the window never gets a pointer to receive events on: no hover, no click. Nothing changed on screen.
- **The virtual pointer.** `scripts/real-app-pointer.c` (61 lines) is a small Wayland client.
  - It adds a pointer with the wlr virtual-pointer protocol and takes `move X Y`, `down` and `up` on stdin.
  - `real-app-links.sh` builds it in each run's output dir with the system's `wayland-scanner`, gcc and `libwayland-client`. It reads the protocol XML from the cargo registry's `wayland-protocols-wlr` sources (only the XML; no crate is added), or from `VP_XML`.
  - It connects only to the private sway's socket (`WAYLAND_DISPLAY` set to it), is fed through a FIFO, and is stopped with sway.
- **Finding the " > ".** `scripts/real-app-links.py sep` finds it on a screenshot. It takes the first line drawn in the link colour, leaves out the underline's rows, and splits the glyph columns into words at gaps of 6px (gaps inside a word are 4px at most). "Tax prep > Plan" is four words, and the third is the ">".
- **What the real app did** (WebKitGTK, release build, private sway, at d3f458b's code):
  - The " > " of `[[Tax prep#Plan]]` is at 569,167.
  - A plain hover on it changed only a 114×1px strip, the link's underline. No preview opened.
  - Ctrl+hover on it, with Ctrl held by a wtype keyboard, opened a 462×306 preview at 485,174. It shows the "Tax prep" note with its Plan section. A page preview shows the whole note and scrolls to the heading only when the note is taller than the preview; this note is short.
  - Moving the pointer away closed the preview: the screen matched the shot from before the hover.
  - A left click on the " > " opened Tax prep. The active tab the app saved (in its local storage, in the run's private data dir) was `Tax prep.md`, and the screenshot shows the Tax prep note.
  - `Links.md` was byte-identical on disk before and after the pointer steps.
- **Old code.** On 8038b29's frontend the script fails "no ' > ' found": the link draws as two words, "Tax" and "prep#Plan".
- **Port 1420.** During this round, port 1420 was held by a Vite server started from another worktree (`grove-s1208-rd`), whose parent had exited. I left it alone. The script now takes `PORT`, and the runs above used a copy of the release binary built with `TAURI_CONFIG='{"build":{"devUrl":"http://localhost:1430"}}'` (saved to `/tmp/grove-s1208-rp-grove-1430`). My target dir's own binary was rebuilt afterwards with the default port 1420.

### Should-fix

- **Menu timing.** The timer now ends only on a frame where:
  - the tooltip has been placed (not parked at `top: -10000px`);
  - it is visible, has a height, and sits inside the window;
  - its top row's matched letters are the query.

  It times five rounds of `[[`, `A`, `d`, `a`, with Escape, Shift+Home and Backspace clearing the line between rounds. It checks each key's median (under 50ms) and every key (under 100ms). Medians, old code and new code alike: about 38ms to put the menu on screen on `[[`, and about 11ms for each typed key.
  - 8038b29: `[[` 34/37/38/38/38, `A` 11/12/11/11/10, `d` 11/11/11/12/11, `a` 11/11/12/11/11.
  - d3f458b: `[[` 48/37/38/38/39, `A` 11/11/11/11/11, `d` 12/11/11/12/11, `a` 11/11/12/11/11.
- **Modes and the embed.** Each Ctrl+E's result is asserted: the view's `is-reading-mode` class, Live Preview, then Reading view, then back to Live Preview. The heading embed must include "Plan body text" and must not include "Intro.". In both views it shows only "Plan", "Plan body text. ^abc", "Sub" and "Sub text.".
- **The disk check.** In `real-app-links.sh` every check prints PASS or FAIL, and any FAIL makes the script exit 1. That covers the note changed on disk, no " > " found, the hover, Ctrl+hover, closing and click checks.
- **The hover check's wording.** It said "previews the heading" while it only looked for text that the whole note also contains. It now says "previews the linked note (Tax prep, with the Plan section)".

### Nit, for the later merge with main

Local main (d460e82) added `test-property-paste` to the `test` script, and this branch adds `test-link-display`. When the two are merged, keep both. I didn't merge main here.

### Tests after review round 1

- `tsc --noEmit` is clean.
- `test-link-display`: 29/29 at d3f458b. On 8038b29 it fails 14: the folder line, five link texts in each view, the table cell in each view, and the " > " inside the link.
- `real-app-links.sh`: all 7 checks pass on the new code. On 8038b29 it fails at "no ' > ' found".
- I didn't rerun the whole `npm test` suite: no app code changed since 54280e4's run (110 of 112).
