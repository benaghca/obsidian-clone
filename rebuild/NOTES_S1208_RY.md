# S1208 RY: a date typed as bare digits in a date property

Branch `rebuild/s1208-ry`, from local main `c6fd9f4`. RW's real-app finding 7: in a `date` property, after the calendar's Escape, typing `11032026` saved `2026-12-02` with no warning.

## What was wrong

There were two causes, one per engine. Both are confirmed with real input.

**WebKitGTK (the real app):** the native date field never moves to its next part.
- Seen in the real app with an on-screen event log (temporary, not committed).
- Every digit rolls the part it is on: the month went 01, 11, 01, 03, 02, 02, 12, 02, then 12. The note kept 2026-12-02.
- `input` fires on each digit; `change` only fires on blur.
- Tab and Right move to the next part natively; a typed digit never does, not even a month's "4".
- Script can't move the native part. A script-made ArrowRight (with WebKit's `keyIdentifier`) or "/" keypress did nothing. WebKitGTK runs the field's key handling for real keys only.

**Grove itself (shows in Chromium, so it would show in any engine that advances):**
- Chromium fires `change` each time a part fills. Grove wrote the note, and `render()` drew a new row with a new `<input>` because the row's signature includes the value.
- It then focused the new input, which starts at its first part with an empty digit buffer.
- In headless Chromium, `11032026` over 2026-12-02 saved **2026-02-06** on `c6fd9f4`.
- The `change` arrives while Chromium is moving focus between parts (`document.activeElement` is `BODY` at that moment). So a check on the focused element can't tell that the field is being typed in.

**Obsidian:**
- Obsidian's date property is the native `<input type="date">` (`datetime-local` for Date & time) in Electron's Chromium.
- So the field moves on by itself once a part is full: `11032026` is 11/03/2026.
- Sources, read from public pages only:
  - Help, Properties (https://obsidian.md/help/properties): "Date properties are stored in the following format: `date: 2020-08-21`". Date & time is `2020-08-21T10:30:00`. "The date picker follows your operating system's default date and time format."
  - Forum, "Date properties over 4 digits not rendering properly" (v1.5.12): "Currently it will automatically jump to month input from the fifth, giving a similar streamlined experience typing in plain text dates."
  - Forum, "Date & time property type doesn't display or edit seconds" (v1.9.9): the field is `<input type="datetime-local">`.

## What changed

**`src/editor/dateTyping.ts` (new, 153 lines):** `typeDates(input, commit, leave)` follows typing in a date or datetime field.
- **While the field moves itself, it is left alone.** Grove counts the digits and learns which part they land in from what changed in the value.
- **Once that part is full, Grove takes the next keys.** A part is full at its width, or when no further digit could fit, like a month starting with 2.
  - Digits fill the following parts in the order the locale shows them (`Intl.DateTimeFormat().formatToParts`: month, day, year in en-US).
  - Right and Left, Tab and Shift+Tab, and the separators `/ - . : , space` move between those parts. Up and Down step the part. Backspace starts the part over. For a datetime, A or P set AM or PM.
  - The value is written when the field is left (blur, Enter, Tab past the last part), through the same writer as `change`.
- **Keys left to the field:** Ctrl, Alt and Meta chords, Enter and Escape. In WebKitGTK the first two digits of a part still go through the field itself, as before.
- **Resetting:** a click on the field starts over from the part clicked, and so does leaving it.
- **An empty field** has no value to read a part from, so typing starts at its first part, over today's date.
  - WebKitGTK already shows today's date as the empty field's grey placeholder.
  - A field whose part was just cleared with Backspace isn't "empty" this way: it is typed natively, and its other parts stay.
- **Saved values** stay in Obsidian's format: `YYYY-MM-DD`, and `YYYY-MM-DDTHH:MM` (`:SS` only when the seconds aren't zero).
- **Day overflow:** a day past the month's end becomes that month's last day (11/31 is 11/30). That is visible in the field before it is saved.

**`src/editor/properties.ts` (+16/-4):**
- `value()` hooks `typeDates` onto the date and datetime inputs. `change` and the new writer share one `commit`.
- `render()` keeps a row whose date field already shows the value just written: same name, type and display, only the value differs. It doesn't focus that row again, so Chromium's field stays on the part it is on.
- A value changed elsewhere (another pane, the note's text, the disk) still replaces the row, because the field doesn't show that value.
- This covers both the note's Properties block and the File properties view.

**Not changed:**
- The calendar icon and picker, and the datetime clock.
- Arrow keys, editing one part, Enter leaving the field, Backspace on a part.
- Paste: the native field takes no paste, before and after.

## Before and after in the real app

**Setup:**
- `scripts/real-app-date.sh` runs the release build (built here, without custom-protocol, loading the dev server).
- It runs inside a private headless sway (`WLR_BACKENDS=headless`, its own `XDG_RUNTIME_DIR` and socket, `WAYLAND_DISPLAY` set to that socket, `DISPLAY` unset), with a scratch vault under `/tmp/grove-s1208-ry-app.*`.
- Input:
  - Clicks are real clicks through a virtual pointer (`real-app-pointer.c`).
  - Keys are typed with wtype.
  - In each case the field is clicked, Escape closes WebKitGTK's calendar, the keys are typed, then a click lands in the note's body.
- The saved value is read from the note on disk.
- **"Before"** is the same script and binary serving `c6fd9f4`'s front end (a `git archive` copy).
- **Dev port:** another worktree's dev server held port 1420, so the binary was built with `TAURI_CONFIG='{"build":{"devUrl":"http://localhost:1427"}}'` and run with `PORT=1427`.

| Case (note starts `due: 2026-12-02` unless noted) | Keys | c6fd9f4 | after |
|---|---|---|---|
| Typed over a date | `11032026` | **2026-12-02** (wrong, silent) | 2026-11-03 |
| Empty date (`due:`, type date) | `11032026` | **nothing saved** | 2026-11-03 |
| Day part only | click the day, `15` | 2026-12-15 | 2026-12-15 |
| Arrows | Right, Right, `2027`, Left, Up | 2027-12-03 | 2027-12-03 |
| Enter leaves | `11`, Enter | 2026-11-02 | 2026-11-02 |
| Backspace only | Backspace | 2026-12-02 (a half date isn't saved) | 2026-12-02 |
| Backspace, digit | Backspace, `4` | 2026-04-02 | 2026-04-02 |
| Datetime (`when: 2026-12-02T08:15`) | `11032026094500p` | **2026-01-02T08:15** | 2026-11-03T21:45 |
| Paste `2026-11-03` | Ctrl+V | 2026-12-02 (no paste) | 2026-12-02 |
| Calendar | click the icon, click the 15th | 2026-12-15 | 2026-12-15 |

- **Screenshots:**
  - `/tmp/grove-s1208-ry-app.qoMQKH` (before) and `/tmp/grove-s1208-ry-app.3fjESn` (after).
  - While typing over a date, the after run's field reads 11/03/2026.
- **The datetime field** shows month/day/year, hour:minute:second and AM/PM in WebKitGTK, the same order `partOrder` gives.
- **Cleanup:** sway, the app, Vite, the pointer and wl-copy were stopped by the script; wl-copy is stopped by its own PID only.

## Tests

- **`src/editor/dateTyping.test.ts`, 15 tests.** They run against a simulated native field in both behaviours: WebKitGTK, which rolls every digit, and Chromium, which moves on.
  - Coverage: part order for en-US, en-GB, sv-SE and datetime; when a part is full; 11032026 in both engines; a one-digit month; the day part alone; an empty field; arrows, separators, Up, Backspace and Tab once Grove fills the parts; day overflow; a click starting over; datetime with PM; Backspace then a digit left native; Ctrl, Enter and Escape left to the field.
  - The module doesn't exist at `c6fd9f4`.
- **`scripts/test-s1208-ry.mjs`, headless Chromium, real pointer and keys, 9 checks.** Added to `npm test` after `test-s1208-rt.mjs`.
  - 7 of the 9 fail on `c6fd9f4`: typed over a date (2026-02-06), the field kept while typing, empty (0002-06-03), the day alone (2026-05-01), arrows (0002-08-02), Enter (2026-01-02), datetime (2026-05-06T08:15).
  - Backspace-then-digit passes on both.
  - The last check (a value written elsewhere still shows) printed no result in the `c6fd9f4` run.
- **`scripts/real-app-date.sh`:** the real-app before and after above. 3 cases fail on `c6fd9f4`; all 10 pass after.
- **`tsc --noEmit` and the full `npm test` chain**, run once through the gate: tsc passes, and 115 of the 122 test and posttest commands pass.
  - My runner's shell called `vitest run` without `node_modules/.bin` on its PATH (exit 127). Run separately, `npx vitest run` passes: 141 files, 2207 tests.
  - `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math` are the environment failures that also fail on main.
  - `test-web-embeds` ("with the caret on its line it stays drawn") also fails alone on `c6fd9f4`.
  - `test-math-typing` and `test-bases-card-links` failed under load and pass alone.
  - Screenshots the run rewrote were restored.

## Net line change

Against `c6fd9f4`:
- App source: `dateTyping.ts` +153 (new), `properties.ts` +16/-4.
- Tests: `dateTyping.test.ts` +178 (new), `test-s1208-ry.mjs` +130 (new), `real-app-date.sh` +136 (new).
- `package.json`: one command added.

## Known gaps

- **The part order comes from `Intl` in the page's locale.** WebKitGTK lays the field out from the same system locale; they matched here (en-US). A system whose `Intl` locale differs from the field's would fill the wrong next part.
- **WebKitGTK draws no highlight on the focused part here,** so nothing shows which part Grove is filling. In Chromium the native highlight stays on the part where Grove took over.
- **An empty field always starts at its first part.** A click on its day placeholder followed by digits types the month. There is no value to tell the part from.
- **Backspace while Grove fills the parts** starts that part over without blanking it. The value can't hold a half date.
- **Shift+Tab on the first part, and Tab past the last part, aren't the native moves:**
  - Shift+Tab on the first part is left to the field.
  - Tab past the last part leaves the field to its row, as Enter does.
- **A Bases table cell's date field gets `typeDates` too.** Its row redraw (`bases/`) wasn't changed, because BV owns Bases. In WebKitGTK the cell only writes on blur, so typing isn't cut off. In Chromium a cell might still redraw after a part fills. Not checked.
- **Paste into a date field** does nothing, as before. Obsidian's native field doesn't take a paste either.
- **Not checked in Obsidian itself;** its behaviour above is from its public help and forum.
