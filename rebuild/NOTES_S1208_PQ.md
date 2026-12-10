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
- **First pass: no real clipboard paste into a Properties field.** The review r1 retry below did get a native Ctrl+V and Shift+Insert into a value; native Ctrl+Z still could not be driven.
  - The headless seat has no pointer. In the first pass, `wtype` keys did not trigger WebKitGTK's clipboard and undo commands (Ctrl+V, Ctrl+C, Ctrl+Z) in any contenteditable, including the note body (CodeMirror), not only Properties.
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

- **`propertyFields.ts` paste handler.** As of review r1, the handler first works out what the field should read after the paste:
  - it takes the selection as text offsets, clamped to the field (`selectedOffsets`);
  - the expected text is the field text with that range replaced by the one-line paste.
- **Native command.** It runs `insertText` only when this field is the focused element, and only after setting the selection to that range inside the field (`select`). That way the document-wide command cannot act on another field or outside the field.
- **Check after the command.**
  - If the field now reads exactly the expected text, it is left alone. Since review r2, it is also left alone when it changed and differs only by no-break spaces inside the pasted span (see review round 2).
  - In every other case the field is given the expected text: the command returned false or threw, reported success without inserting, changed something else, or the field was not focused. An `input` (`insertFromPaste`) is then dispatched, so suggestions and the cancel flag see it as typed text.
  - In every case the caret ends collapsed after the pasted text.
- **Unchanged:** the normal path (`insertText`, so the paste stays on the undo stack) and the stored front matter format. The blur handler saves `commit(raw)` exactly as before.
- **Removed:** the round's first fallback `insertAtCaret`.
- `scripts/test-property-paste.mjs` (new) is added to `npm test` after `test-property-links`.
- No shared helper changed. No FW or RV files were touched (embeds.ts, livePreview.ts, editor.ts, noteEditors.ts, render.ts).

## Review r1 fixes

- **Blocker: a selected-text paste with a no-op command.**
  - **Problem:** the first fallback only ran for a collapsed caret. With "today" selected and `insertText` returning true without inserting, the paste was lost.
  - **Fix:** the check is now "does the field read the expected text", worked out before the command. It covers a selection, a caret, a partial or different change, and a whitespace-only paste the same way.
  - **Tests:** cases 5 and 6. Case 5 fails on 0a4856e: `a no-op command still replaces the selection ("Pick [[PqTarget]] today")`.
- **Should-fix: a false result or throw after the command changed the field, and whitespace.**
  - **Problem:** the first fallback could insert a second time, or at the wrong offset, if the command had already changed the field.
  - **Fix:** when the field matches the expected text, nothing more is done. When it reads anything else, the expected text replaces the field text, so nothing is inserted twice.
  - **Whitespace:** a whitespace-only paste is held to the same rule. A pasted bare line break becomes one space, the same as inside a longer paste.
- **Should-fix: focus and the selection's edges.**
  - **Fix:** the selection is validated and clamped to the field before either path runs. A start before the field counts as 0, and an end after it counts as the field's end.
  - **Native command:** it runs only when the field is the focused element, with the selection reset inside the field. A missing selection means the end of the field.
  - **Test:** case 7. It fails on 0a4856e, where the paste was lost: `the paste replaces the field's part of the selection only ("no links herefalse one…noop two!")`.
- **Should-fix: native paste and undo in the Linux app.** One more bounded try in the private headless sway (never the user's display), with `wtype` keys placed so their physical codes match no Grove hotkey, and with focus, paste and Enter in one virtual keyboard:
  - **Native Ctrl+V: verified.** `wl-copy` held "one\ntwo", the `plain` value was focused via "Add file property" plus `plain`, and a real Ctrl+V was pressed. The field read "one two", and Enter saved `plain: one twono links here`; the caret was at the start, because a value without links is focused with the caret at its start. Shift+Insert did the same. Ctrl+Shift+V did nothing.
  - **Native Ctrl+Z: not verified.** A `wtype` Ctrl+Z after the native paste did not undo it, and the second paste was saved too. But a `wtype` Ctrl+Z after typing "abc" in the command palette's plain `<input>` did not undo either. So in this harness the keyboard undo shortcut does not reach WebKitGTK's undo at all, in any field. This could not be resolved without spending the round on the harness.
  - **What is verified about undo** in this WebKitGTK is the earlier measurement above. After a paste through the handler, the browser's undo command (`execCommand("undo")`) fires `historyUndo`, restores the text from before the paste, and Enter writes nothing.
  - **Verified natively:** Ctrl+V and Shift+Insert paste, one-line joining, and the save.
  - **Not verified natively:** the Ctrl+Z shortcut.
- **Nit: a quoted value through the fallback.** Case 8 uses `quoted: "first\n  second"` with `insertText` refused:
  - after the paste and Enter, the source line is exactly `quoted: "first\n  secondx y"`;
  - a second forced paste followed by Escape puts the field back to `first\n  secondx y`, and the document and file are byte-identical to before.
  - It passes on 0a4856e too; it guards PP's preservation through the fallback.

## Review round 2

- **Blocker: a no-break space selected, a bare line break pasted, a no-op command.**
  - **Problem:** the r1 check turned every U+00A0 in the field into a space before comparing. With `"A\u00a0B"`, the no-break space selected, and a pasted "\n" (one ASCII space), the unchanged field compared equal to the expected `A B`, and the paste was lost.
  - **Fix:** the comparison is exact first. The allowance for browser-made no-break spaces now applies only when the field changed (`after !== before`), the text before the paste and after it is byte-identical to the original, and the difference is inside the pasted span only. An unchanged field therefore always gets the expected text.
  - **Test:** case 10 uses the existing no-op stub. The field reads `A B` with an ASCII space, the caret is at 2, and Enter saves `spaced: A B` with only that line changed. The writer drops the quotes because `A B` reads back the same as a plain scalar.
  - On 3c54723 it fails: `the pasted line break replaces the no-break space with a space ("A\u00a0B")`.
- **Should-fix: exact native insertion into a field that already holds U+00A0.**
  - **Problem:** this used to fail the comparison, so the r1 code replaced the field's text, which took a good paste off the native undo path.
  - **Fix:** exact equality is now checked first, and the allowance is limited to the inserted span.
  - **Test:** case 9 pastes "c\nd" after `A\u00a0B` with the real command. The field reads `A\u00a0Bc d`, real Ctrl+Z restores `A\u00a0B`, and Enter writes nothing.
  - On 3c54723 it fails: `Ctrl+Z takes that paste back out ("A\u00a0Bc d")`.
- **Should-fix: identical-text replacement leaves the selection highlighted.**
  - **Fix:** after every paste the caret is collapsed after the pasted text, whether the command's result was kept or the field was given the text. Moving the selection is not an edit, so the native undo entry stays.
  - **Tests:** case 6 (real command) now checks the caret. New case 6b does the same with the no-op stub: text unchanged, caret collapsed at the end, Enter writes nothing.
  - On 3c54723, 6b fails: `the caret is after the paste with a no-op command too ({"collapsed":false,...})`.
- **Nit: stubs that insert and then fail.** Case 3 adds `insert-false` and `insert-throws`, where the command inserts the text and then reports failure. In both, the paste appears once, the caret follows it, and the saved line is exact. This pins the no-double-insert guarantee. It passes on 3c54723 too, as expected: that code already compared the result.
- **Test note:** in case 10 the value suggestions open on the paste's `input`, and the old `A\u00a0B` is offered first. Pressing Enter with the list open picks it, as Enter picks a suggestion anywhere. The test closes the list with Escape first and checks that the edit stays. This is the existing suggestion behavior, unchanged.
- **How the failures were shown:** each new check was run against the 3c54723 `propertyFields.ts`. Each later case ran in a copy of the test without the earlier failing cases, so every new case got its own failing run. The current handler was put back and checked with `cmp`.
- Native keyboard Ctrl+Z in WebKitGTK stays the recorded limitation. The harness was not touched this round.

## Tests

`test-property-paste.mjs` runs in headless Chromium. The clipboard is filled by a real Ctrl+C in a scratch textarea, and Ctrl+V and Ctrl+Z are real key presses that run the browser's own paste and undo (CDP `commands`). The paste event is trusted. Selections are made with real Shift+ArrowLeft presses, except in case 7, where the selection is set to run out of the field.

- **Probe:** a Ctrl+C/Ctrl+V round trip in a textarea returns "one\ntwo".
- **Case 1:** paste into the linked value `related`. The field reads `See [[PqTarget]] todayone two`, and the file is exactly the old file with that one line changed.
- **Case 2:** a second paste, then Ctrl+Z. The text from before the paste returns, and Enter writes nothing to the document or the disk.
- **Case 3:** `insertText` stubbed to return false, to throw, and to return true without inserting. Each time:
  - the paste lands on one line in `plain`;
  - a typed `!` follows the pasted text;
  - Enter saves exactly that line, and nothing else in the file changes.
- **Case 4:** with `insertText` refused, a paste into the `items` list's add field reads `two three`, and Enter adds `  - two three`.
- **Case 5:** "today" is selected in `pick: Pick [[PqTarget]] today`, and the command reports success without inserting. The paste of "one\ntwo" replaces the selection, and the file changes only to `pick: Pick [[PqTarget]] one two`.
- **Case 6:** "one two" is selected, and a real paste of "one\ntwo" replaces it with identical text. The field is unchanged, there is exactly one `input`, and Enter writes nothing.
- **Case 7:** the selection runs from inside `plain` to the next row. Only the field's part is replaced, the `items` row is untouched, and only the `plain` line changes on disk.
- **Case 8:** the quoted-value fallback described above, with the exact source after save and after Escape.
- **Cases 6b, 9 and 10 and the `insert-*` stubs:** see review round 2.
- **Results:**
  - On 0163ba8 it fails at the first case 3 check.
  - On 0a4856e it fails at case 5. With cases 5–6 removed, it fails at case 7.
  - On 3c54723 it fails at case 6b, then at case 9, then at case 10 (review round 2).
  - Now all 53 checks pass.

## Checks

- `tsc --noEmit`: clean.
- `test-property-paste.mjs`: 53 PASS (34 at review r1).
- **Review round 2 checks.** Load was high, so only narrow checks ran: `tsc --noEmit` clean, `test-property-paste.mjs` 53 PASS, `test-property-links.mjs` 55 PASS, vitest `propertyFields.test.ts` 4 passed. The full suite below is from review r1. Only `propertyFields.ts`'s paste handler and its own test changed since then.
- `test-property-links.mjs`: 55 PASS.
- vitest `src/editor/propertyFields.test.ts`: 4 passed.
- **Full `npm test` after the review fixes.** Every one of the 96 steps was run one at a time, carrying on past failures, so the whole chain is covered: 91 OK, including `test-property-links` and `test-property-paste`.
  - Four failures are the same ones as on main, unrelated to this change: `test-r27a` (status bar cluster), `test-r27g` (pill padding), `test-canvas-notes` (module specifier) and `test-math` (KaTeX fonts).
  - vitest failed one timing test, `unlinked.test.ts` "is quick on a long note" (2060 of 2061 passed). That file passed when rerun alone (4/4).
  - The 53 screenshots the suite rewrote were restored with `git checkout`.

## Net line change (against 0163ba8)

| File | Lines |
|---|---|
| `src/editor/propertyFields.ts` | +67 −1 |
| `package.json` | +1 −1 |
| `scripts/test-property-paste.mjs` | +306 (new) |

Product code is +66 net.

## Known gaps

- **Fallback undo.** A paste that takes the fallback is not on the browser's undo stack, so Ctrl+Z won't take it out (measured, case 4 of the "after" table). Escape still restores the value as it was before the edit. The fallback only runs where `insertText` does not give the expected text, which neither Chromium nor this WebKitGTK does for an ordinary paste.
- **Native Ctrl+Z in WebKitGTK.** The Ctrl+Z shortcut could not be verified natively, because `wtype` Ctrl+Z reaches no undo in this harness, not even in a plain `<input>`. Native Ctrl+V and Shift+Insert paste were verified. Undo of the paste was verified through the browser's undo command.
- **"Add property" row in WebKitGTK.** A new row is dropped when the window loses keyboard focus before the name is typed. This was seen only between `wtype` calls. It is not in this round's scope and is not changed.
- **`wtype` keycodes and Grove's physical-key hotkeys.** Grove's hotkeys match by physical key, which `wtype` does not set to the letter's own key. This affects any `wtype`-driven check of Ctrl chords and is not a product change.
- **Bases text cells.** They share the handler but have no fixture of their own in this test.
