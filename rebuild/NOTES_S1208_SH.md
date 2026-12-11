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

- Headless Chromium can't click inside a native select's list through CDP. The test therefore opens the select with a real click and picks the option with real keys. Clicking an option with the real pointer was done in the real app, not in the committed test.
- The real app was checked at 1600 and 720px at zoom 0 only. Zoom levels were checked in Chromium, where the browser preview uses CSS zoom in place of the webview zoom.
- On its own line, a control wider than the card (only seen at 500px with zoom 2, below the real window's 720px minimum) shrinks its text with an ellipsis rather than overflowing.
