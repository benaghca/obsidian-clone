# S1208 SC: arrow keys in the Filter property picker and the Properties popover

Branch `rebuild/s1208-sc` from 2754f91 (RX, review r3 PASS, with local main b02b993 merged in). This round builds on RX's menu keyboard work (`data-menu-keys`, the `composing` guard) and closes the two gaps RX logged.

## The problem, confirmed

RX left two Bases search fields whose lists ignored the keys while the field had the focus.

- **The Filter menu's property picker** ("Filter property search", opened by `showMenuChild` from a filter row's property button or from "Add filter"). The field had no `data-menu-keys`, so the menu's key handler returned early for every key but Escape.
- **The Properties popover** ("Find or create..."). Its list is a column of checkbox rows inside one menu row, not menu items, so even `data-menu-keys` alone would not do. Down would have jumped past the list to "Hide all".

Confirmed with real clicks and key events in headless Chromium: `scripts/test-bases-picker-keys.mjs` run on a `git archive` of 2754f91 (see Tests). Confirmed in the real app too (see "In the real app").

| Step (real pointer and keys) | 2754f91 | this branch |
|---|---|---|
| **Filter picker:** open it ("Add filter", or a filter's property button) | opens, caret in Search, nothing highlighted | same, and the chosen property is highlighted (scrolled into view) |
| ↓ / ↑ | nothing moves | the highlight moves, wraps at the ends, kept in view; the field keeps the caret |
| Type `prio` | the list filters | same, and the first match is highlighted |
| Enter | nothing; the picker stays | picks the highlighted property, as a click does |
| Escape | closes the picker, the Filter menu stays | same |
| Hover, then ↓ | (no keys) | ↓ goes on from the hovered row; one row is shaded (the chosen one gives its shading up) |
| **Properties popover:** open it | opens, caret in "Find or create...", nothing highlighted | same, and the first property is highlighted |
| ↓ / ↑ | nothing moves | the highlight moves through the properties, wraps, kept in view in the scrolling list |
| Type `prio` | the list filters | same, and the match is highlighted |
| Enter | nothing | shows/hides that property as a column (the same write as a click on it); the popover stays, the field keeps the caret, the row stays highlighted |
| Click a row | toggles it; the focus is left on its checkbox | toggles it; the field takes the focus back, so the keys go on working |
| Escape | closes | closes |

"Find or create...": nothing in Grove creates a property from this field by mouse either, so Enter with no match does nothing (see Known gaps).

## A WebKit-only bug found in the real app

In the real app, ↑↑ then Enter in the Filter picker first picked nothing. A temporary on-screen readout in `menu.ts` (removed, restored from a copy) showed what happened:
- The first ↑ moved the highlight from "owner" to "due", as it should.
- Before the second ↑, the highlight was gone (`sel=-1`), with no menu closed.

**Cause:** the pointer was still resting on the Filter menu row whose button opened the picker. When the keys scrolled the picker, WebKitGTK sent a `mousemove` to the element under the resting pointer, at the same coordinates. The Filter menu row took it as hover, and a menu's hover clears its submenu's highlight (`this.child?.select(-1)`). Chromium (and so the headless tests) sends no such event. That is why the test passed while the app failed.

The same move would also let a resting pointer take the highlight from the keys in any menu list that scrolls under it, RX's view menu included.

**Fix:** menus (and the Properties list) act on a `mousemove` only when the pointer's position changed (`pointerMoved` in `menu.ts`). A real move still hovers at once.

## What changed

| File | Change |
|---|---|
| `src/bases/filterMenu.ts` | The picker's field gets `data-menu-keys`, so Down/Up/Enter reach the picker through the menu's own key handler. The highlight starts on the chosen property, or on the first match while searching. As in RX's view menu, the list is redrawn on committed text only (`compositionend`, or an `input` outside composition), so an input method's composition is not cut off by a redraw that remounts the field. |
| `src/shell/menu.ts` | `showMenuChild` takes an optional `selected` index (highlighted and kept in view on open). `pointerMoved` skips stationary mousemoves for row hover. |
| `src/bases/menus.ts` | The Properties popover: one highlight (`is-selected`), moved by a real pointer move or by Down/Up in the field, kept in view (`scrollIntoView({block:"nearest"})`). Enter clicks the highlighted row's checkbox, the same toggle and write as the mouse. A redraw keeps the highlight on the toggled row and gives the field its focus back. A composing key is left to the input method; Escape stays with the menu, which closes. |
| `src/styles/bases.css` | The picker shades the chosen property only while no row is highlighted. The Properties list shades the highlighted row (`.is-selected`) instead of `:hover`, so the pointer and the keys share one highlight. |
| `scripts/test-bases-picker-keys.mjs` | New. Added to `npm test` after RX's `test-bases-view-keys.mjs`. |

No file format changes: the Properties toggle writes the view's `order` exactly as a click did, and a picked filter property is the same filter expression as by mouse.

## Obsidian's behaviour

The round's rules allow no network, so I did not fetch Obsidian's docs or forum pages. From Obsidian's documented suggestion lists (the quick switcher, link and property suggestions, the Bases property menus): ↑/↓ move the highlight while the caret stays in the search field, Enter picks the highlighted entry, and Esc closes the list. Typing filters with the first match highlighted. That is what both lists now do. Nothing here invents a key Obsidian does not have; the configure key RX logged stays out, as the brief says.

## In the real app

Private headless sway only:
- **Display:** `WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1`, with `XDG_RUNTIME_DIR=/tmp/grove-s1208-sc-run` and socket `/tmp/grove-s1208-sc-run/wayland-1`.
- **Environment:** the app, `grim` and the input driver saw only that socket, with `GDK_BACKEND=wayland` and `DISPLAY` unset.
- **Vault:** `/tmp/grove-s1208-sc-vault`, with `Keys.base` over two notes holding `status`, `priority`, `due` and `owner`.
- **Tooling:** RW's session script and virtual keyboard/pointer driver, copied into `/tmp/grove-s1208-sc-tools`, retargeted to SC's paths, not committed.
- **Binary:** RW's debug build, which loads its frontend from Vite on :1440, run against this worktree's Vite. This change is frontend-only.

| Step | Result |
|---|---|
| Properties → ↓↓ | "file name" → "created time" highlighted |
| Type `pri`, Enter | `priority` added to the view's `order` in `Keys.base` and shown as a column; the popover stays with "priority" highlighted |
| Escape | the popover closes |
| Filter → property button "status" | the picker opens with "status" highlighted |
| Type `own`, Enter | the filter becomes `owner == ""`, the same as picking it by mouse (the value is cleared for a new property) |
| Reopen on "owner", pointer resting on the Filter row, ↑↑, Enter | **before the WebKit fix:** nothing picked (the file kept `owner == ""`). **After:** "priority" highlighted, and Enter writes `priority == 0` |
| Reopen, Escape | the picker closes; the Filter menu stays |
| Reopen, type `stat`, hover and click "status" | the filter becomes `status == ""` |

Open times, from pixels (RW's `measure.py`, with grim's ~15 ms granularity and the driver's delivery included): Filter menu 110–111 ms and Properties popover 111–112 ms, 3 runs each. That is the same as RW's file-menu figure with this harness (111–113 ms). Nothing in this round touches how a menu opens.

Two traps in this harness, worth knowing:
- In this headless WebKit session the screen can lag one input behind, so a single screenshot right after a key may show the state before it. The arrow results above were confirmed by what Enter wrote to the file, and by the temporary readout.
- RW's `session.sh` records the wrong pid for Vite. So `down` left RW's Vite (started Dec 9 21:29 from the RW worktree) holding :1440 until I stopped it today. The SC copy's `down` also stops the Vite on its port when it runs from this worktree. The RW script is unchanged: RW is closed for commits.

## Tests

`scripts/test-bases-picker-keys.mjs`: headless Chromium against the Vite dev server, with real CDP pointer and key events. Typed letters are key events with text; IME is driven by `Input.imeSetComposition` and `Input.insertText`. The vault has one note with 27 properties, so both lists scroll. It checks:
- **Filter picker** (`SC_ONLY=filter`):
  - it is drawn within two frames of the click, and the field has the focus;
  - it opens on the chosen property; ↓/↑ move, wrap and stay in view;
  - typing filters and highlights the first match; ← moves the caret;
  - Enter picks into the draft row; Escape closes only the picker;
  - with the pointer resting on the Filter row, a WebKit-style stationary mousemove after each ↑ keeps the keyed highlight, and Enter picks the keyed row;
  - hover then ↓, with one shaded row; a click picks;
  - a composing Escape keeps the picker and its focus, and a composing Enter picks nothing; the preedit text does not filter, the committed text does;
  - nothing is written for a draft.
- **Properties popover** (`SC_ONLY=properties`):
  - it opens with the field focused and the first property highlighted, with no menu item below highlighted;
  - ↓/↑ move, wrap and stay in view in the scrolling list;
  - typing filters and highlights; Enter shows the property (checked against `order`), the popover stays, the field keeps the focus and the row stays highlighted; Enter again hides it;
  - hover highlights only that row; a click toggles it and gives the field back the focus, and ↓ goes on from the clicked row;
  - with the pointer resting on a row, a stationary mousemove after ↓ keeps the keyed highlight;
  - a composing Enter toggles nothing and a composing Escape keeps the popover; committed text filters; Escape closes.

Results (all through `gheavy`, one at a time):

| Run | Result |
|---|---|
| `test-bases-picker-keys.mjs`, this branch | 44 checks pass |
| same test on a `git archive` of 2754f91, filter part | 5 pass, 5 fail, stops at "Enter closes the picker" |
| same, properties part | 2 pass, 5 fail, stops at "Enter shows "priority" as a column" |
| this branch with the stationary-mousemove guard removed (menu.ts and menus.ts) | fails "Up twice with the pointer resting on the Filter menu keeps the keyed highlight (priority -> null)", then stops at Enter |
| this branch with the guard removed from the Properties list only | fails "with the pointer resting on "due", Down keeps the keyed highlight" |
| `npx tsc --noEmit` | clean |
| vitest (in `npm test`) | 141 files, 2203 tests passed |
| full `npm test` + posttest, 125 commands | 119 passed, 6 failed; see below |

The six failures in the full run:
- `test-r27a`, `test-r27g`: already failing on main (status bar and pill styling), unrelated.
- `test-canvas-notes` ("Failed to resolve module specifier @codemirror/state") and `test-math` ("KaTeX fonts are loaded from the app itself"): rerun alone, both fail the same way on 2754f91. Pre-existing.
- `test-math-typing`: passed when rerun alone (timing).
- `test-bases-card-links`: the known flake. It failed 4 of 5 runs on this branch and 3 of 4 on 2754f91 (one solo rerun each, then 3 alternating runs), always at the List view's "Vanish" step after a background tab redraws the dashboard ("a notice when the found note cannot be loaded", or the row not there yet for `scrollIntoView`). Not menu code.

`git checkout -- rebuild/round*-shots` restored the tracked screenshots after each run.

## Net line change

Product code (`git diff --numstat` against 2754f91):

| File | + | − |
|---|---|---|
| `src/shell/menu.ts` | 14 | 2 |
| `src/bases/menus.ts` | 26 | 9 |
| `src/bases/filterMenu.ts` | 8 | 3 |
| `src/styles/bases.css` | 2 | 2 |
| `package.json` (test list) | 1 | 1 |
| **total** | **51** | **17** (net +34) |

Plus the new test `scripts/test-bases-picker-keys.mjs` (154 lines) and these notes.

## Known gaps

- **"Find or create..." does not create.** Grove has no create path in this popover, by mouse either, so Enter with no match does nothing. Adding a property from here (Obsidian adds a formula or property column) is a feature, not a key, and is left out.
- **Not fetched:** Obsidian's public pages (no network in this round). The behaviour above is the standard Obsidian suggestion-list behaviour as known, not checked live.
- **The Group menu's "Filter groups" field and its property picker** (`groupMenu.ts`, also through `showMenuChild`) were not part of this round. The picker now accepts a `selected` index, but the Group menu's lists are unchanged.
- **The stationary-mousemove guard compares coordinates only** (see Review r1 for how it now follows every move in the window). Before the first menu of a session opens, nothing is followed, so the first stationary event after that opening counts as a move once. In practice the pointer moves to reach the opener.
- **The real-app check used RW's debug binary** (frontend from this worktree's Vite). No Rust changed in this round.

## Review r1 (FIX_SC_r1.md)

The independent review of 543bd08 found one blocker and three should-fixes. All four are fixed, each with checks in `test-bases-picker-keys.mjs` that fail on 543bd08.

| Finding | Fix |
|---|---|
| **Blocker:** Enter on the picker's first highlight (the filter's own property) replaced a saved `status == "active"` with `status == ""` and reset its operator. A click on the checked row did the same before this round. | `filterMenu.ts`: accepting the property the filter already has just redraws the Filter menu (closing the picker) and keeps the expression, operator and value. A different property still replaces it as before. |
| Shared mousemove guard missed a real re-entry: it only stored coordinates from menu rows, so leaving a menu and coming back to the same point was ignored, across menus too. | `menu.ts`: one capture listener on the window, added when the first menu opens, follows every mousemove and marks which events moved. `pointerMoved(e)` asks about that event, so every handler gets the same answer for the same event. |
| The Properties redraw kept the highlight on a row that had moved out of view (a shown property joins the columns at the top), so the next Enter could toggle it unseen. | `menus.ts`: the redraw scrolls the kept highlight into view. |
| The Properties list and "Hide all" could both be lit. | `menus.ts`: lighting a property clears the menu's own highlight (new `clearMenuHighlight()` in `menu.ts`). A real move onto the menu's other rows clears the property highlight. The list row's move no longer reaches the enclosing menu row, which would shade the whole popover. |

**Checks added** (all pass now; on a `git archive` of 543bd08, 9 checks fail):
- **Saved filter, Enter:** opening the picker on the saved `status == "active"` and pressing Enter at once leaves `Keys.base` unchanged and the row reading "status is active". On 543bd08 the file had `status == ""`.
- **Saved filter, click:** a click on the checked "status" also keeps it.
- **Moved row:** Up to the last property (prop24), Enter shows it; it moves to row 3, highlighted and in view. On 543bd08 it was out of view. Enter hides it again, and the row goes back to the bottom, in view.
- **One highlight:** hovering "Hide all", then a property row, then "Hide all" lights one row each time.
- **Re-entry:** leaving the menu clears it; coming back to the very same point lights "Hide all" again. Down then takes the highlight back into the list.

**Results** (through `gheavy`):
- `tsc` clean.
- vitest `src/shell src/bases`: 40 files, 627 tests. On the first try `view.test.ts` failed to load, because it stubs `window` without `addEventListener` and the listener was added when the module loaded. It is now added on the first `showMenu`.
- `test-bases-picker-keys`: 57 checks pass. `test-bases-view-keys` passes.
- The full `npm test` result is below.

**Real app**, the same private headless sway and RW debug binary against this worktree's Vite, with `Keys.base` reset to `status == "active"`:
- **Blocker:** Filter → "status" opens the picker on "status"; Enter leaves `status == "active"` in the file, and the Filter menu stays.
- **Resting pointer:** with the pointer still on the row's button, Up, Up highlights "file size" (screenshot), and Enter writes `file.size == 0`. The WebKit stationary-mousemove case still holds with the new guard.
- **Properties pointer walk:** "Hide all", then "folder", then "Hide all": one row lit each time. Out of the menu: nothing lit. Back to the same point: "Hide all" lit.
- Sway, the app and Vite were stopped afterwards: :1440 is free and no socket remains.

**Not changed:** `package.json` conflicts with main c8158f5 on the test line, as the review says. No main merge this round; when integrating, keep every test command from both sides (main's `test-rw-day.mjs`, `test-s1208-sa.mjs`, and this branch's `test-bases-picker-keys.mjs`).

**Net lines, r1:** product +27 −15 (`menu.ts` +16 −8, `menus.ts` +8 −5, `filterMenu.ts` +3 −2); test +37. Against 2754f91 the product change is now +63 −18.

**Full `npm test` after r1** (125 commands, once, through `gheavy`): 121 passed, 4 failed. vitest has 141 files and 2203 tests. The four failures are the same as last round and fail the same way on 2754f91: `test-r27a` and `test-r27g` (already failing on main), `test-canvas-notes` (`@codemirror/state` specifier) and `test-math` (KaTeX fonts). `test-math-typing` and `test-bases-card-links` passed this time.

## Review r2 fixes (FIX_SC_r2.md)

Review r2 of ba37900 found no blocker and confirmed the r1 blocker fixed. It raised three should-fixes and one test nit, all addressed below.

| Finding | Fix |
|---|---|
| **Accepting the same property rebuilt the Filter menu.** It went through `activate()`, which closes the whole menu stack, so a scrolled Filter menu lost its scroll and the row being edited. The same happened after a search that highlights the current property. | `menu.ts`: a menu entry can be `keepsParent`. Choosing it closes only its own submenu, as Escape does, and keeps the menus above. `filterMenu.ts`: the filter's own property is such an entry. Its action only puts the focus back on the row's property button; the filter is not written. Picking another property still closes the stack and rewrites the filter, as before. |
| **A pending Properties save could clear another menu's highlight**, or a newer hover of "Hide all" in the same popover. | `menus.ts`: a write's redraw only runs while the popover's list is still in the page. `clearMenuHighlight(inside)` now clears only the open menu that holds that element (`menu.ts`). A redraw after a write keeps the highlight as it is now: on the toggled row, or on no row if the pointer has since gone to "Hide all". It no longer falls back to the first row. |
| **Every real move over a property row walked the whole list.** | `menus.ts`: the row's handler again lights only when the row changes (`lit !== key`). It still stops a real move from reaching the enclosing menu row. |
| **Nit:** the saved-filter fixture used `==`, the default operator, and the click case inherited the Enter case's result. | The fixture is now `status != "archived"`, and the UI check reads "status is not archived". The click case starts from the saved file again if the Enter case changed it. |

**Checks added to `test-bases-picker-keys.mjs`** (71 checks pass; on a `git archive` of ba37900, the checks below fail where marked):
- **Long, scrolled Filter menu** (`SC_ONLY=long`). New fixture `Long.base` has 49 saved filters; its filter editor scrolls (650 of 1520 px) and is scrolled to the end.
  - Opening the last row's "prop24" picker and pressing Enter keeps the same Filter menu element at the same scroll (870). The focus is on that row's "prop24" button, and the file is unchanged.
  - The same holds after typing "prop24" and then Enter.
  - On ba37900 the menu was rebuilt with its scroll at 0 and the focus on the toolbar's Filter button.
- **Same popover, held write.**
  - Writes are held by wrapping `api.writeNote` in the page. Enter shows "priority"; then the pointer moves to "Hide all" before the write ends.
  - After the write and its redraw, "Hide all" is still the only highlight. On ba37900 "priority" took the highlight back.
- **Another menu, held write.**
  - Enter starts a held write, Escape closes the popover, and Down highlights an item in the Sort menu.
  - When the write ends, the Sort menu's highlight is unchanged. On ba37900 it was cleared.
- The `lit !== key` restore is a cost fix with no visible change, so it has no failing check. The existing hover checks still pass.

**Results** (through `gheavy`):
- `tsc` clean.
- vitest `src/shell src/bases`: 40 files, 627 tests.
- `test-bases-picker-keys`: 71 checks. `test-bases-view-keys` passes.
- The full `npm test` result is below.

**Real app**, the same private headless sway, RW debug binary and this worktree's Vite:
- **Setup:** `Long.base` with 41 saved filters (`status != "archived"` and `owner == "a1"`…`"a40"`). The Filter menu was scrolled with the wheel, and a lower row's "owner" button clicked.
- **Enter at once:** the picker closes, the Filter menu keeps its scroll (a20 at the top before and after), and the focus ring is on that row's "owner" button. `Long.base` is byte-for-byte unchanged (`cmp`).
- **Typing "own", then Enter:** the picker shows only "owner", highlighted; the result is the same as above.
- Sway, the app and Vite were stopped afterwards: :1440 is free and no socket remains.

**Not changed:** the `package.json` conflict with main c8158f5, as the brief says. When integrating, keep main's `test-rw-day.mjs` and `test-s1208-sa.mjs` plus `test-bases-picker-keys.mjs`.

**Net lines, r2:** product +17 −11 (`menu.ts` +6 −3, `menus.ts` +8 −6, `filterMenu.ts` +3 −2); test +58 −5. Against 2754f91 the product change is now +70 −18.

**Full `npm test`** (through `gheavy`): 120 of 125 commands passed. Vitest: 141 files, 2203 tests.
- **Fail on 2754f91 too, as in r1:** `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`.
- **`test-bases-card-links`, unrelated to this change:**
  - It failed at "List embedded: a notice when the found note cannot be loaded" in the full run and in 3 solo reruns. It also failed at that check in the SC round's full run (543bd08). The ba37900 export passed 1 of 2 solo runs and failed elsewhere in the other.
  - A temporary debug copy of the test logged the state just before the click: the link is the element under the point, and the notice "Couldn't open “Ctx/Vanish.md”." appears within 1 ms of the click in Cards, List and Board.
  - With that one extra page read before the click, the copy passes every check.
  - So the click races the List view settling after the test's 400 ms scroll wait; the product shows the notice. r2 touches no link, notice or List code.
  - The test is BV's and outside this brief, so it is not changed here. The debug copy was deleted.
