# S1208 PQ: a multiline paste into a Properties value

The `editable()` field in `rebuild/app/src/editor/propertyFields.ts` is shared by plain-text property values, list add fields (aliases, tags, any list) and Bases text cells. Its paste handler turns a multiline paste into one line. It cancels the native paste and calls `document.execCommand("insertText")`, but it ignored that call's result. If the call failed, the paste disappeared without any sign.

## Before (0163ba8)

- Headless Chromium, with real clipboard, real Ctrl+V and real Ctrl+Z:
  - A two-line paste into a linked text value lands on one line, and Enter saves exactly `related: See [[PqTarget]] todayone two`.
  - Ctrl+Z after a paste restores the text that was there before, and leaving the field then writes nothing.
- With `insertText` refused, the paste is lost and the value stays `no links here`; nothing tells the user. This is the first failure of `test-property-paste.mjs` on 0163ba8:
  `AssertionError: with insertText refused (false) the paste still lands, on one line ("no links here")`.

## Real Linux app (WebKitGTK), private headless sway only

### Setup and harness limits

- **Setup:** the release build of this worktree (`/mnt/build/cargo/grove-s1208-pp/release/grove`, devUrl → this tree's Vite), under `WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 sway -c <own config>`. Everything runs in a new mode-700 `/tmp/grove-s1208-pq-paste.*` dir with its own `XDG_RUNTIME_DIR` and socket:
  - `WAYLAND_DISPLAY` is set to that socket, with `GDK_BACKEND=wayland` and `DISPLAY` unset;
  - XDG config, data and cache dirs and a scratch vault are in the same dir;
  - input is `wtype`, the clipboard is `wl-copy`/`wl-paste`, screenshots are `grim`.
  - sway, Vite, the app and `wl-copy` were stopped after every run. The user's session was never used.
- **What could not be done: a real clipboard paste into a Properties field.**
  - The headless seat has no pointer, and `wtype` keys do not trigger WebKitGTK's clipboard and undo commands (Ctrl+V, Ctrl+C, Ctrl+Z) in any contenteditable. That includes the note body (CodeMirror), not only Properties.
  - The keydown reaches the field and is not prevented, but no `paste`/`copy`/`historyUndo` follows. In-app Ctrl+C put nothing on the clipboard (`wl-paste`: "Nothing is copied"), and Ctrl+Z after typing two letters left them in place.
  - In a plain `<input>` (the command palette) the same `wl-copy` text did paste. `wl-paste` in the same session returned it, so the clipboard itself works.
  - This is the harness, not Properties. I did not use the real display instead.
- **How `wtype` keys behave in this app.** Recorded because later rounds will hit the same problems:
  - **Keycodes.** `wtype` gives the n-th distinct key of a call evdev keycode n: the first key lands on Escape's position, the next on Digit1, and so on. Grove's hotkeys also match the physical key, to support other layouts (`commands.ts` `codeKey`). So a Ctrl+letter chord can run an unrelated command and cancel the browser's action. Measured here:
    - Ctrl+"z" sent on T's position ran **New tab**;
    - Ctrl+"v" sent as the second key ran the Ctrl+1 command.
  - **Fix for keycodes.** Put keys that type nothing before the chord (Shift, Control_R, F13–F24) so the letter lands on Q's position, which has no hotkey. Do not use Meta as padding: it counts as a modifier.
  - **Focus between calls.** Each `wtype` call is a new virtual keyboard, so the window loses and regains keyboard focus between calls.
    - An edited field blurs and saves at that moment.
    - A new "Add property" row is dropped.
    - An action and its undo must be in the same call.

### Measured on 0163ba8 code

These are the paste handler and the browser's own undo, inside WebKitGTK. The route into the field is real keys: command palette, "Add file property" plus the property's name, or "Add alias".

A temporary hook dispatched a `paste` event carrying `text/plain` "one\ntwo" to the focused field, so the real handler ran (F8). F7 called the browser's `execCommand("undo")`. Both hooks were removed, and `git diff` shows only the real change.

| Case | Result in WebKitGTK |
|---|---|
| Paste into the linked text value `related`, then Enter | `insertText` returned true; field `See [[PqTarget]] todayone two`; file line `related: See [[PqTarget]] todayone two` |
| Paste into the aliases add field, then Enter | adds `  - five six` under `aliases:` |
| Paste, browser undo (F7), then Enter (one keyboard) | `beforeinput historyUndo`, the field is back to its text before the paste, nothing written |
| Paste, real Ctrl+Z (on Q's position, one keyboard) | no undo: the keybinding limit described above, also seen with typed text |

So in this WebKitGTK the paste does not fail. It inserts the text and the browser's undo restores what was there before.

### Measured after the change (same harness and hooks)

`0-start` is `related: See [[PqTarget]] today`.

| Case | File line after Enter |
|---|---|
| 1. paste | `related: See [[PqTarget]] todayone two` |
| 2. paste, browser undo | unchanged from case 1 (nothing written) |
| 3. paste with `insertText` returning false: fallback | `related: See [[PqTarget]] todayone twofive six` |
| 4. paste with `insertText` refused, browser undo | `...five sixseven eight`: the fallback insert is not on the undo stack (gap below) |

The probe scripts and hook are kept in `/tmp/grove-s1208-pq-scripts/`, and their screenshots are in `/tmp/grove-s1208-pq-paste.*`.

## What changed

- `propertyFields.ts` paste handler. When `insertText` returns false, throws, or reports success with a collapsed caret and the field text unchanged, the handler inserts the line itself through the new `insertAtCaret`. That function:
  - replaces the selection, or appends at the end if the selection is outside the field;
  - puts the caret after the inserted text;
  - dispatches an `input` (`insertFromPaste`), so suggestions and the cancel flag see it as typed text.

  The normal path is unchanged, and so is the stored front matter format. The blur handler saves `commit(raw)` exactly as before.
- `scripts/test-property-paste.mjs` (new) is added to `npm test` after `test-property-links`.
- No shared helper changed. No FW or RV files were touched (embeds.ts, livePreview.ts, editor.ts, noteEditors.ts, render.ts).

## Tests

`test-property-paste.mjs` runs in headless Chromium. The clipboard is filled by a real Ctrl+C in a scratch textarea, and Ctrl+V and Ctrl+Z are real key presses that run the browser's own paste and undo (CDP `commands`). The paste event is trusted.

- **Probe:** a Ctrl+C/Ctrl+V round trip in a textarea returns "one\ntwo".
- **Case 1:** paste into the linked value `related`. The field reads `See [[PqTarget]] todayone two`, and the file is exactly the old file with that one line changed.
- **Case 2:** a second paste, then Ctrl+Z. The text from before the paste returns, and Enter writes nothing to the document or the disk.
- **Case 3:** `insertText` stubbed to return false, to throw, and to return true without inserting. Each time:
  - the paste lands on one line in `plain`;
  - a typed `!` follows the pasted text;
  - Enter saves exactly that line, and nothing else in the file changes.
- **Case 4:** with `insertText` refused, a paste into the `items` list's add field reads `two three`, and Enter adds `  - two three`.
- **Results:**
  - On 0163ba8 it fails at the first case 3 check (output above).
  - With the change, all 18 checks pass.

## Checks

- `tsc --noEmit`: clean.
- `test-property-paste.mjs`: 18 PASS.
- `test-property-links.mjs`: 55 PASS.
- vitest `src/editor/propertyFields.test.ts`: 4 passed.
- **Full `npm test`, once at the end.**
  - The `&&` chain stopped at step 38, `test-r27a` ("status bar is a right-hand cluster"), which already fails on main and is not related to this change.
  - Everything before it passed, including vitest: 135 files, 2061 tests.
  - The remaining 57 steps were then run one at a time, carrying on past failures: 53 passed, including `test-property-links` and `test-property-paste`.
  - Three failures are the same ones as on main: `test-r27g` (pill padding), `test-canvas-notes` (module specifier) and `test-math` (KaTeX fonts).
  - `test-bases` failed on a frame-time limit ("grouped card scroll frame 50.0ms") and passed when rerun alone (22 PASS).
  - The 53 screenshots and fixtures the suite rewrote were restored with `git checkout`.

## Net line change

| File | Lines |
|---|---|
| `src/editor/propertyFields.ts` | +32 −2 |
| `package.json` | +1 −1 |
| `scripts/test-property-paste.mjs` | +171 (new) |

Product code is +30 net.

## Known gaps

- **Fallback undo.** A paste that takes the fallback is not on the browser's undo stack, so Ctrl+Z won't take it out (measured, case 4). Escape still restores the value as it was before the edit. The fallback only runs where `insertText` fails, which neither Chromium nor this WebKitGTK does.
- **No real clipboard paste in WebKitGTK.** A real clipboard Ctrl+V and Ctrl+Z in WebKitGTK could not be driven from the headless harness (see above). In the real app, the paste, the save and the undo were measured through the handler and the browser's undo command, not through the keyboard shortcuts.
- **"Add property" row in WebKitGTK.** A new row is dropped when the window loses keyboard focus before the name is typed. This was seen only between `wtype` calls. It is not in this round's scope and is not changed.
- **`wtype` keycodes and Grove's physical-key hotkeys.** Grove's hotkeys match by physical key, which `wtype` does not set to the letter's own key. This affects any `wtype`-driven check of Ctrl chords and is not a product change.
