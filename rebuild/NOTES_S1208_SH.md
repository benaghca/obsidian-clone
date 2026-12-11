# S1208 SH notes: settings dropdowns stay inside their card

Branch rebuild/s1208-sh. The brief is at 1373ae3, on e9cb453. Local main 4ebb156 (SB) was merged in first, with no conflicts.

## The bug and its cause

In Settings → Editor → Display, the "Embedded web pages" dropdown ran past its card's right edge, with the chevron drawn over the "l" of "Always load". This is what Chris photographed on Dec 10.

It came from the row's flex layout, and every settings row shares that layout:

- `.setting-item-info` was `flex: 1 1 auto`, so its basis was the description's full one-line length.
  - webEmbeds' description is about 1200px long at zoom 0.
- When the row was too narrow, both columns shrank in proportion to their basis. The info took most of the shrinking, but the control column (`min-width: 0`) still lost about 80px.
- The native `<select>` can't shrink below the width of its longest option, so it spilled out of its shrunken container. The chevron is positioned against that container, so it landed in the middle of the label.
- The webEmbeds row overflowed at every window width and every zoom level.
- Every other settings dropdown did the same once the window got narrower:
  - Properties in document, New link format, Default location for new attachments and Deleted files overflowed at 1000px and below.
  - All of them overflowed at 600px.
- At narrow widths and zoom 2, text inputs (fonts, Excluded files, Daily notes paths) and sliders ran out of their cards, sometimes on the left.

### Measured before the fix

Headless Chromium, mock vault (`.sh-scratch/repro.mjs`, not committed). Distance from the select's right edge to its card's right edge:

| zoom | 1920 | 1280 | 1000 | 800 | 600 | 500 |
|---|---|---|---|---|---|---|
| 0  | +62 | +62 | +73 | +88 | +103 | +111 |
| 1  | +74 | +74 | +95 | +111 | +128 | +136 |
| 2  | +89 | +107 | +130 | +147 | +163 | +172 |
| -1 | +52 | +52 | +62 | +74 | +87 | +93 |

The real app shows the same, in WebKitGTK under a private headless sway:
- at 1600px the select runs about 64px past the card (`s1208-sh-shots/before-real-1600.png`);
- at 720px, the window's minimum width, the modal clips it and shows a horizontal scrollbar (`before-real-720.png`).

## The fix (CSS only, `src/styles/settings.css`)

- In settings cards (`.setting-group:not(.mod-hotkeys) > .setting-items > .setting-item`):
  - the row wraps;
  - the info is `flex: 1 1 200px`;
  - the control is `flex: 0 1 auto; max-width: 100%; margin-left: auto`.

  So the control keeps its own width, and the description wraps beside it. When that would leave the description under 200px, the control moves to its own line under the description, right-aligned. At wide widths nothing moves except the long-description rows, which now wrap beside their control instead of under it.
- `min-width: 0` on `.dropdown`, `.setting-input` and `.slider`. This is a last resort for a control on its own line that is still wider than the card (500px at zoom 2). It never applies while the control has room: at every width of 600px and up, the webEmbeds select keeps its full width.
- Hotkeys rows are left out: their chips stay beside the command name, as before. With the rule applied, every chip dropped to its own line at 600px, and those rows never overflowed anyway.
- The graph panel's rows (graph.css), the search sort dropdown (r27q/r27r check its 166px width) and the confirm dialog are untouched: they are not in `.setting-group > .setting-items`, and `min-width: 0` only matters when a container is narrower than its select.
- Menus are unchanged. The dropdowns are still native selects: no animation, and the list opens at once.

### After

| Where | Result |
|---|---|
| Chromium, widths 1920 to 500, zoom 0, 2 and -1 | The webEmbeds select is inside its card, and its chevron sits at the select's right end. |
| Chromium, widths 600 and up | The select keeps its full width: 152px at zoom 0, 219px at zoom 2. "Always load" and "Off (show the link)" are unclipped. |
| Chromium, 600px at zoom 0 | The select sits under the description, which is 272px wide. |
| Chromium, every section at 1280/800/600/500 and zoom 0 and 2 | Every control is inside its card. |
| Real app, 1600px | The select is inside the card (`after-real-1600.png`). |
| Real app, the native list at 1600 and 720 | It opens directly under the select, at the select's width, inside the card's width, with "Off (show the link)" readable (`after-real-1600-list-open.png`, `after-real-720-list-open.png`). |
| Real app, choosing by click | Clicking "Off (show the link)" wrote `"webEmbeds": "off"` to `.grove/app.json` and left `.obsidian/app.json` as it was; clicking "Always load" set it back. |

The real-app check used SB's dev-URL debug binary, unchanged. It loads http://localhost:1420, which was this worktree's Vite. The display was a private headless sway under /tmp/grove-s1208-sh-run, the vault was /tmp/grove-s1208-sh-vault, and input went through `scripts/ra-day/vinput.py`. Everything was stopped afterwards: the app, sway, Vite and the input driver, by pid.

## Test: `scripts/test-s1208-sh.mjs` (in `npm test`, after test-s1208-sb)

Headless Chromium with real clicks and keys, on the mock vault with an `.obsidian/app.json` of its own.

- **Opening:** Ctrl+, opens Settings; a click on Editor shows the dropdown.
- **webEmbeds layout, at widths 1920, 1280, 1000, 800, 600 and 500 and zoom 0, 2 and -1:**
  - the select is inside its card;
  - the chevron is at the select's right end;
  - the select keeps its full width (at 600 and up);
  - the description reads beside or above it, at least 120px wide.
- **Every section:** every control in every settings section is inside its card, at 1280, 800, 600 and 500, zoom 0 and 2.
- **Choosing an option:**
  - A click on the select focuses it, then ArrowDown and Enter choose "Click to load".
  - `.grove/app.json` gets `"webEmbeds": "click"`. It is Grove's own key, so `.obsidian/app.json` is untouched.
  - The select is still inside its card afterwards.
  - At 600px, New link format (one of Obsidian's keys) chosen the same way writes `"newLinkFormat": "relative"` into `.obsidian/app.json` and keeps the key already there.
- **Results:**
  - On the old CSS (settings.css as at e9cb453, which is still main's): 46 checks fail and 41 pass.
  - On the fix: all 87 pass.

## Other checks

| Check | Result |
|---|---|
| test-r27q, test-r27r (search sort dropdown), test-obsidian-vault, test-web-embeds, test-paste, test-r27e | All exit 0. |
| Full `npm test` (with posttest), through gheavy | Vitest passed: 142 files, 2211 tests. |
| test-r27a | Fails at "status bar is a right-hand cluster". It is known to fail on main (see 4ebb156's merge note) and is about the status bar. |
| Every command after r27a, run one by one because the `&&` chain stops at the first failure (90 commands, posttest included) | 89 pass, test-s1208-sh among them with 87/87. The other is test-r27g, also known to fail on main, at "pills are 13px normal text..." (the new-tab pills, not settings). |
| Tracked `round*-shots` | Restored after each run. |

## Net change

- settings.css: +20 lines.
- package.json: one command added.
- test-s1208-sh.mjs: +165 lines (new).
- s1208-sh-shots: 8 PNGs, about 640 KB.

## Known gaps

- Headless Chromium can't click inside a native select's list through CDP. Clicking an option with the real pointer is now automated in the real app (`scripts/test-s1208-sh-real.mjs`, see Review r1 fixes); that script is not in `npm test`.
- On its own line, a control wider than the card (only seen at 500px with zoom 2, below the real window's 720px minimum) shrinks its text with an ellipsis rather than overflowing.
- See Review r1 fixes for what is still cut off at 720px and zoom 3.

## Review r1 fixes

Review r1 (REVIEW_SH_r1.md) failed 0189fa5 on two blockers and two should-fixes. Each is answered below.

### Blocker 1: a pointer pick of an option, automated

**Why Chromium cannot do it.** Headless Chromium (HeadlessChrome/159) draws an open `<select>` list in a separate popup widget, not in the page. A real CDP click on the select does open it (`select.matches(':open')` is true). But `Input.dispatchMouseEvent` only reaches the page's own widget.

An experiment (`.sh-scratch/popup-exp.mjs`, not committed) opened the list and then clicked at 14 offsets under the select, 8 to 86px down. The value never changed. Keys sent after the click do reach the list.

So `test-s1208-sh.mjs` keeps the real click plus ArrowDown/End and Enter, and the pointer pick moved to a real-app check that is automated and repeatable.

**`scripts/test-s1208-sh-real.mjs` (new).** It runs with `GROVE_DEV_BIN=/path/to/debug/grove node scripts/test-s1208-sh-real.mjs`, through gheavy.

What it starts:
- A private headless sway (`WLR_BACKENDS=headless`, its own `XDG_RUNTIME_DIR` under `/tmp/grove-s1208-sh-real-run`).
- Vite on port 1420, with a dev-only probe plugin (`scripts/sh-real/`, used only by this script's Vite config, never by `npm run dev` or the build).
- The dev-URL debug build, on a fresh vault and config under `/tmp/grove-s1208-sh-real-*`.
- Pointer and keys through `scripts/ra-day/vinput.py`; screenshots through grim. Both only on the private socket, with `DISPLAY` unset.

What it does:
1. Ctrl+, opens Settings, and typing "Embedded web" filters to the row.
2. At 1600px zoom 0, 720px zoom 0 and 720px zoom 3:
   - It clicks the select with the pointer.
   - It finds the open list as the block of pixels that changed under the select (grim before and after).
   - It checks the list's left and right edges against the card's.
   - It clicks an option with the pointer: "Off (show the link)", "Click to load" and "Off (show the link)" respectively.
   - It reads the value and label back from the page, checks that the list closed, that `.grove/app.json` holds the choice, that `.obsidian/app.json` is untouched, and that the chosen label shows whole inside the card.
3. It stops sway, the app, Vite and vinput at the end, also on failure.

720px is the window's minimum width and 3 is the highest zoom.

Results: 30/30 pass, twice in a row.

| Real app | Card (x) | Open list (x × y) | Option clicked → saved |
|---|---|---|---|
| 1600px, zoom 0 | 575..1275 | 1103..1255 × 286..358 | Off → `"webEmbeds": "off"` |
| 720px, zoom 0 | 231..651 | 479..631 × 317..390 | Click to load → `"click"` |
| 720px, zoom 3 | 254..629 | 330..593 × 702..773 | Off → `"off"` |

Shots: `s1208-sh-shots/r1-real-list-open-*.png` and `r1-real-chosen-*.png`.

### Blocker 2: "inside the card" means within its left and right edges

The open list is a native popup that WebKitGTK places under the select, at the select's own width. It may run below the card's bottom edge when the row is the card's last, as the reviewer saw. That is how a dropdown list behaves: it floats over what is below it.

So this round reads "inside the card" horizontally, as the brief says: the list must lie within the card's left and right edges.

The table above is the evidence, measured from the pixels of the open list:
- At 720px and zoom 3 the list spans 330..593 within the card's 254..629.
- At 720px and zoom 0 it spans 479..631 within 231..651.

Before the fix the closed select itself ran 52 to 172px past the card's right edge (see "Measured before the fix"), and the list with it.

### Should-fix 1: controls stay usable when a row is narrow

**CSS.** `.setting-item-control` in a card now has `flex-wrap: wrap`. When a row's controls don't fit side by side, each wraps onto a line of its own instead of giving its width to its neighbours. Examples:
- the Excluded files field and its Add button;
- a slider and its value and Restore default button.

**Test.** The every-section audit now also checks that each select, `input.setting-input` and `input.slider` is at least its natural width (from a hidden copy of it), or the row's width less a small margin when the row is narrower than that.

At 720px and zoom 3, `test-s1208-sh.mjs` uses three controls for real:
- **Dropdown:** picks the longest label, "Off (show the link)", and checks it shows whole (263 of 263px) inside the card, and that `.grove/app.json` holds it.
- **Text field:** clicks the Excluded files field, which focuses it, types "Archive" with key events, and clicks Add. The field is 339 of its 339px with Add on the line below. Archive is listed, and `.obsidian/app.json` holds `"userIgnoreFilters": ["Archive"]`.
- **Slider:** presses the Font size track and drags it, 16 → 22 → 27. `.obsidian/appearance.json` holds `"baseFontSize": 27`, and Restore default puts it back to 16. The slider is 173 of 173px.

The browser preview zooms with CSS `zoom` on the page. That also multiplies the settings modal's `85vh` height, so at zoom 3 the modal is 1.7 times the window's height and its last rows sit below the window, where no pointer reaches. The app zooms its whole webview, so there the modal fits. For these interaction steps the test gives the modal the height it has in the app, and clears it afterwards.

### Should-fix 2: conditional fields shown before the sweep

Before the every-section sweep, the test reveals three conditional fields with real clicks and keys and checks that each appears:

| Setting changed | Field it shows |
|---|---|
| Default location for new notes → In the folder specified below | Folder to create new notes in |
| Default location for new attachments → In the folder specified below | Attachment folder path |
| Daily notes' Date format → Custom | Custom format |

**Sweep after the reveal.** Every section, every control inside its card and at a usable width:
- zoom 0 and 2 at 1280, 800, 720, 600 and 500px;
- zoom 3 at 1280, 1000, 800 and 720px.

At zoom 3 the sweep stops at 720px, the desktop window's minimum width. Below it, at 500px and zoom 3, which the app cannot reach, the Hotkeys chips and the sliders don't fit. The webEmbeds layout loop still covers 1920 down to 500px at zoom 0, 3, 2 and -1.

### Results

**`test-s1208-sh.mjs`:**

| CSS | Result |
|---|---|
| r1 CSS | 157/157 pass. |
| Before the fix (8055bb7) | 74 fail. |
| 0189fa5, without control wrapping | 5 fail, all "keeps its own width". For example: Excluded files at 720px zoom 3 was 242 < 339px; sliders at 500px zoom 2 were 97 < 144px. |

**`test-s1208-sh-real.mjs`:** 30/30 pass, twice.

**Settings tests, through gheavy one at a time:**
- test-lazy-views 32, test-obsidian-vault 32, test-paste 94, test-r27e 32 and test-template-create 29: all pass.
- test-friction exits 0.
- test-web-embeds 35, test-r27q 73 and test-r27r 53 (the search sort dropdown): all pass. The round*-shots were restored afterwards.

**Still cut off at 720px and zoom 3.** These are not dropdowns running out of their card, and changing them would mean new option text or a new nav layout, so they are left as they are:
- "Move to Grove trash (.trash folder)" shows with an ellipsis. Its dropdown already takes the row's full width (339px).
- The left-hand section names are cut by the nav column.

Shots: `s1208-sh-shots/r1-chromium-{webembeds,files,appearance}-720-zoom3.png`.

**Net change in r1:**
- settings.css: +3 lines.
- test-s1208-sh.mjs: rewritten, about 310 lines.
- test-s1208-sh-real.mjs: +212 lines, new.
- scripts/sh-real: 3 files, 92 lines.
- 9 PNGs.
- package.json: unchanged in r1. It still conflicts with main c4f2f6d, which was not integrated, as asked.
