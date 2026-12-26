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

As of review r37 (what each review changed is under "Review r1 fixes" to "Review r37 fixes").

**`src/editor/dateTyping.ts` (new):** `typeDates(input, commit)` follows typing in a date or datetime field.
- **While the field moves itself, it is left alone.** Grove counts the digits and learns which part they land in.
  - Mostly from what changed in the value.
  - When nothing changed (a 4 on April), from the one part already showing what was typed. That also works when the field sends no `input` event for such a digit. Only if the field may be on that part and not on AM/PM, which takes no digit. A click not well inside a part leaves the field on one of the parts either side of it; AM/PM is known after a click well inside it; both move with Left, Right and Tab. With nothing narrowed down (a field not measured), only in a field with no AM/PM.
- **Once that part is full, Grove takes the keys.** A part is full at its width, or when no further digit could fit, like a month starting with 2.
  - Digits fill the following parts in the order the locale shows them (`Intl.DateTimeFormat().formatToParts`: month, day, year in en-US). The order is worked out once per field.
  - Right and Left, Tab and Shift+Tab move between those parts.
  - A separator (`/ - . : , space`) ends the part being typed. Right after a part moved on by itself, the separator does nothing.
  - Up and Down step the part. Backspace and Delete blank it. For a datetime, A or P set AM or PM.
  - Tab past the last part, or Shift+Tab before the first, moves to the next or previous control, as the native field does.
  - A key Grove takes also keeps its keyup from the field: WebKitGTK opens the calendar on Space.
- **What Grove fills is kept apart from what the field shows.**
  - A part may be blank, and each part holds the number typed, even when it doesn't fit: 29 stays 29 until the year is typed, and a day of 39 stays 39.
  - The field shows blank parts from the date it held (or today, for an empty field), with each part cut to fit for display only.
  - While the date is incomplete or isn't a real date, it is faint (`.is-partial` in `properties.css`).
- **Leaving the field** (blur, Enter, Tab past the end) writes the date only if it is whole and real:
  - every part was entered, the year with all four digits;
  - seconds may be left out;
  - no part was typed past its range.
  - Otherwise the field goes back to the last value saved, and nothing is written.
  - A part blanked natively (Backspace or Delete with the field typing itself) is a half date the field can't hold. Left that way, the field goes back to the date saved before. Only when every part is cleared is the property cleared.
- **One writer, on leaving.** Typing writes nothing until the field is left, whether the field took the digits itself or Grove did.
  - The field's own digits get the same checks (13 as a month, which WebKitGTK shows as 12, or a year of two digits).
  - Chromium's `change` after each part it fills writes nothing, so a part typed wrong never leaves another date saved.
  - Leaving an unfinished or wrong entry goes back to the date saved before the typing began.
- **A calendar choice** is an `input` event the page didn't see a key coming for.
  - A keydown the field may take as a change marks that key as typing while it is down. The keys are a digit, a letter (AM/PM), Backspace, Delete, Up, Down, Left, Right, Tab, Page Up or Down, Home or End; not Space, which changes no date. (Leaving a part with a digit pending sets it: Chromium makes a lone 0 in the day 01 on Right.)
  - A mark belongs to its key (by its `code`, once however often it repeats), and an `input` while any key is marked is typing. An `input` uses up no mark.
  - Only a key's own keyup ends its mark, even when the key's text changed (Shift pressed meanwhile). So do a click, leaving, and a key that may open the calendar: Alt+Down or Up, F4, and Space outside a draft.
  - Other keys leave the marks alone: Shift, Alt, Ctrl chords, Tab between parts, F2, Escape, another key's keyup.
  - Any other trusted `input` is a choice. It is written at once (on its `change`) and ends any draft or wrong part.
  - With the calendar open, the page gets no keydown in either engine, so a day chosen there by keys is a choice too (see "Review r5 fixes").
  - Events sent by script (`isTrusted` false) write nothing.
- **Seconds:**
  - Untouched seconds are kept when another part is edited.
  - Re-entering the whole date and time to the minute (year, month, day, hour and minute all typed in this edit) sets seconds not typed to none.
  - Typing the minutes alone, or any part, keeps the seconds, and so does stepping them with an arrow.
  - Backspace on the seconds clears them to none, not to the old ones.
- **A digit where no digit fits** (AM/PM) right after a part moved on by itself stays with that part: seconds typed 69 are 69, refused. That holds whether Grove moved on from the seconds or the field typed the 6 itself and Grove took the 9. Anywhere else it is dropped, never left to the field underneath.
- **The last part filled early by one digit** (a 6 in 24-hour seconds) takes the next digit as its own, whether Grove or the field types it: 69 is refused, whatever the field rolls it to (WebKitGTK shows 59).
- **A click on the field:**
  - Unfinished: Grove goes on at the first blank part.
  - Finished: the draft stays in the field, unsaved, and the field takes the keys itself again. Leaving writes it, or what was typed over it. A part then cleared or typed wrong goes back to the date saved before. A calendar choice is written at once.
- **A change the field makes itself during a draft** (a key the draft leaves to it, such as Page Up where the field steps a part) hands the draft to the field, as a click does. The part it changed is the field's own; any other part the draft had blank or wrong (a day past its month's end among them) stays wrong, greyed, until set again. The field's own step or AM/PM letter on that part sets it, and so do its digits, or a new draft's. A part cleared in the field and set again is told against the last whole value it held; an AM/PM letter that makes it whole sets AM/PM. A part wrong when a new draft starts (AM/PM shown from the clock, say) stays wrong in it and through a second handoff; a click on that draft goes on at it. WebKitGTK's field does nothing with Page Up here.
- **The part the field is on** is followed where it can be: learned from a digit, from focus from a control before the field (Tab, Enter on the name: the first part), from a click well inside a part of a whole value (where each part is drawn is measured in the field's font, with the 1px either side properties.css gives each part in both engines; a year before 1000 measured with four digits, as the field draws it; not when a number isn't two digits, the value doesn't fit the field, the field has a lang of its own, or the field is drawn at another size than its CSS size, as under the browser preview's CSS zoom), or the part the field changed at a handoff; kept by Backspace, Delete, a step, a letter or Escape; moved by Left, Right and Tab. Any other click or key, or a part filled (Chromium may move on by itself) loses it, as does a digit after a full part while the field has no value (there is nothing to take over). A digit, step or letter is credited to that part; when it isn't known, to the one part that changed, or the one part showing a digit that changed nothing (only if the field may be on it and may not be on AM/PM, which takes no digit). Digits typed while the field has no value (another part blank) count for the part it is on. While the part isn't known, every key the field takes is kept; when the field has a value again after having none, the keys are played over the value before them, from each part the field might have been on, moving on after a full part (Chromium) or not (WebKitGTK). A way whose result is the value shown is one the keys may have gone. In it, a part typed is right if what was typed fits (a year with four digits; 13 shown as 12, or a lone 0 shown as 01, is wrong), a part stepped is right, a part not reached keeps what it had. A step may also have been ignored (WebKitGTK and Page Up), so both are tried. The ways are carried forward key by key: where the field is (part, digits typed into it) and, for each part, only what its value comes to in the value shown (not reached, not shown, shown but wrong, right), since a later key sets a part without regard to what it held. A key that sets no part shares the ways it had; a click shares one set for every part. The work is bounded at 20000 per replay: ways looked at, copied, merged or summed up, each charged before it is done, and a trail keeps at most 600 keys (past that, every part is wrong and leaving goes back). Past the budget the ways aren't known, which isn't taken as a sign the edit is wrong: the keys are played again keeping, for each part and each thing it may come to, only what the other parts may come to alongside. An outcome that leaves another part not shown in every way is dropped; of the rest, a part wrong in any is wrong, one right in every is right, otherwise as it was; a part with none means no way. That covers more ways than the real ones, so it errs toward wrong whenever some way fits (see Known gaps for when none does). The part the field is on is known if every place in some way agrees on it (a place with a part that may come to nothing shown is in none). The trail ends if every place agrees; otherwise it is played again for at most the next four digits, and any other key starts a new trail from the value shown (none while the part is known). A part wrong in any way is wrong; one right in every way is right; one that some way leaves as it was stays as it was, wrong if it was. With no way at all, every part is wrong. A click while the field has no value is one more key (from it the field may be on any part). When every way ends on the same part, the part is known again.
- **The note goes while its date has focus** (Ctrl+Tab or anything else that shows another note in the pane, or Ctrl+W closing a split's last tab): the field is left first, so what was typed is written to that note, or dropped if unfinished. The same for File properties when another pane becomes active, and for any date field when the page itself goes (the browser's `beforeunload`, before its last flush) or the window is closed (before the close's flush). A field taken off the page any other way writes nothing: its row was replaced because the property changed under it (undo, the file changed on disk).
- **Keys left to the field:** Ctrl, Alt and Meta chords, Enter and Escape. In WebKitGTK the first digits of a part still go through the field itself, as before.
- **An empty field** has no value to read a part from, so typing starts at its first part. Leaving it unfinished saves nothing.
  - A field whose part was just cleared natively with Backspace isn't "empty" this way: it is typed natively, and its other parts stay.
- **Saved values** stay in Obsidian's format: `YYYY-MM-DD`, and `YYYY-MM-DDTHH:MM` (`:SS` only when the seconds aren't zero).

**`src/editor/properties.ts`:**
- `value()` hooks `typeDates` onto the date and datetime inputs. It is their only writer (properties.ts no longer listens to `change` for them). `commit` marks the input as the one writing.
- `render()` keeps that input's row while its own value is written, as long as only the value differs and the field shows exactly what was written. Only in that case does it skip putting focus back. Chromium's field then stays on the part it is on.
- Any other change redraws as before, including a value changed elsewhere and other rows' focus.
- This covers both the note's Properties block and the File properties view.

**`src/styles/properties.css`:** the faint `.is-partial` date (+4).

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

First round, at 8c076c3. The counts after review r1 are under "Review r1 fixes".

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

Against `c6fd9f4`, after review r37:
- **App source:** `dateTyping.ts` +785 (new), `properties.ts` +44/-4, `properties.css` +22, `noteEditors.ts` +40/-3, `propertiesView.ts` +4/-1, `main.ts` +9/-5, `bases/cells.ts` +184/-13, `editGate.ts` +12/-6, `vaultWrite.ts` +680/-136, `handoffStore.ts` +29/-9, `vaultRoot.ts` +9, `quitFlush.ts` +12/-1.
- **Tests:** `dateTyping.test.ts` +1546 (new), `test-s1208-ry.mjs` +791 (new), `bases/cells.test.ts` +1603 (new), `saveLoss.test.ts` +22/-1, `saveBoundary.test.ts` +4/-2, `real-app-date.sh` +782 (new).
- **`package.json`:** one command added.

## Known gaps

- **The part order comes from `Intl` in the page's locale.** WebKitGTK lays the field out from the same system locale; they matched here (en-US). A system whose `Intl` locale differs from the field's would fill the wrong next part.
- **WebKitGTK draws no highlight on the focused part here,** so nothing shows which part Grove is filling. In Chromium the native highlight stays on the part where Grove took over.
- **A wrong part credited after a click Grove places beside a literal** (review r23): if the field is in fact on a part that isn't one of the two beside the click, a digit it already shows changes nothing. A candidate also showing that digit is then credited, and the next digit can start Grove's draft at the wrong part. In Chromium a click on a literal went to a part beside it; no ordinary route to the mismatch was found.
- **An empty field always starts at its first part.** A click on its day placeholder followed by digits types the month. There is no value to tell the part from. Since r1 such an unfinished entry saves nothing.
- **A blanked part shows the date's old part, faint, not WebKitGTK's blank.** The value can't hold a half date. Left that way, nothing is saved.
- **A repair to the very digit a wrong part shows, after a click Grove can't measure** (a field with a lang of its own, the browser preview's CSS zoom, a number not two digits), in a field with AM/PM, isn't taken: the digit changed nothing and may have gone to AM/PM. The part stays wrong and leaving goes back. Typing another value first, or a click well inside the part, sets it (review r21).
- **Tab and Shift+Tab past the field's ends** move to the next or previous focusable control in document order (`tabAway`), not through the browser's own focus navigation.
- **When a digit changes nothing and two parts show it** (a 4 typed on April 4, or a 1 on 01/01), the part stays unknown until a digit changes something. Review r2 asked to change this only if it could be done safely; it wasn't changed (see "Review r2 fixes").
- **Leaving the window in the middle of a date ends it.** WebKitGTK blurs the field when its window loses keyboard focus, so an unfinished draft goes back to the last value saved, and a whole one is written. Seen in the real app with the probe described under "Review r2 fixes".
- **The calendar can't choose the date the field already shows.**
  - GTK's calendar sends nothing for the day it already has selected; it stays open. A native field behaves the same way.
  - So with an unfinished draft showing November 2, clicking the 2nd chooses nothing. Leaving keeps the date saved before (real app, Samepick).
  - Chromium's picker likewise sends no event for an unchanged value.
- **A calendar choice is told from typing only by the key whose keydown came before it.** The field's `input` carries no source.
  - With the calendar open, the page got no keydown in either engine (r5 probes).
  - Seen in both engines: a key's own `input` comes between its keydown and its keyup.
  - An `input` arriving after that key's keyup, or a native edit with no keydown before it, would count as a choice. Neither was seen.
  - With two editing keys down at once, which key made which `input` isn't known; while either is down, every `input` is typing. A key that made no change keeps its mark until its keyup.
  - A keyup the page never gets (the key let go while focus was elsewhere) leaves its mark until a click, leaving or an opening key. A calendar choice before then would wait for leaving, and be undone by leaving if a part was still wrong.
  - The other way round, a click or an opening key ends every mark, so a key's own `input` arriving after one of them would count as a choice. In both engines a key's `input` came before its keyup and nothing came between (r5 to r8 probes); neither ordering was seen.
  - A key the field took without a change, held down while the calendar opens with no click or opening key, would leave its mark for the calendar's first `input`. That choice would then wait for leaving. Here the calendar opened on a click (both engines) or on Space's keyup (WebKitGTK, r1). A click ends every mark, and so does Space; so do Alt+Down, Alt+Up and F4, taken as opening keys. A calendar opened by any other key would not end them.
- **WebKitGTK's calendar barely takes the keyboard here.** Down and Return do nothing when it opens; after Tabs, Space works its month buttons. Seen with wtype's virtual keyboard in the private headless sway; not checked with a physical keyboard.
- **Clearing every part clears the property,** as a native empty field does. One part left blank keeps the date.
- **Digits typed natively in the last part roll within it,** as WebKitGTK's own field does. Grove takes over only once the part is full: after a 6 in the seconds no digit fits, so the 9 is Grove's and makes 69, refused.
- **The headless Chromium test reads notes through the browser mock backend,** not files on disk: there is no disk there. The WebKitGTK script reads the files. Since r3 it tells a missing line from an empty value.
- **A Bases table cell's date field gets `typeDates` too.** Its row redraw (`bases/`) wasn't changed, because BV owns Bases. In WebKitGTK the cell only writes on blur, so typing isn't cut off. In Chromium a cell might still redraw after a part fills. Not checked. Since r23 a cell's write is tracked work the close waits for, and a read-only field (a file timestamp) is left to the field (see "Review r23 fixes"). Since r24 cells' writes to one note go one at a time. Since r25 each is bound to the vault that accepted it and follows a rename of its note, and edits the text still queued for the note, if any (see "Review r25 fixes"). Since r26 only a queued text no later write has passed, and each write is made over the text it started from, merged onto the note if another window changed it; a read refused during a switch is retried at a growing pause (see "Review r26 fixes"). Since r28 a change made from a queued text takes its place in the queue and the queue's replay sends it, after any replay of the note still out; whenever the note's state changed before the change commits, the value is set again on what is there now, and an editor that opened the note meanwhile reloads it (see "Review r28 fixes"). Since r29 a retry whose property was changed elsewhere to another value reports a conflict instead of writing over it; an open editor takes the written text itself, and the next cell write waits for that; a replay out follows a move and stops on a delete (see "Review r29 fixes"). Since r30 a replay out is found at its path now: a later write there waits for it, and its landing reaches the editor at the path it wrote. A delete retires its record at once, and a move rewrites that record to the new path (see "Review r30 fixes"). Since r31 a note queued at the old name meanwhile gets a key of its own, and a cell change to a note open in this window waits for a replay out there (see "Review r31 fixes"). Since r32 a move's refused rewrite of a replay's record is retried by each commit, which reports failure until it is made, and an editor's own save (typing in Properties too) waits for a replay out at its note (see "Review r32 fixes"). Since r33 storage that can't be had, or a key that can't be read, counts as a failure, never as an absent record, on every path that moves, retires or loads a record; a record whose write landed but whose read-back failed is still recognized as its own; and a delete's retirement that fails is owed (see "Review r33 fixes"). Since r34 a start loads from one snapshot of the queue, and a .obsidian edit that can't be read is kept (see "Review r34 fixes"). Since r35 a written `.obsidian` edit's record is removed oldest first, and a newer one stays until every older one is confirmed gone (see "Review r35 fixes"). Since r36 one refused access to storage counts as refused, even if the next one works (see "Review r36 fixes"). Since r37 an access that gives nothing counts the same way (see "Review r37 fixes").
- **A part left wrong by a draft handed to the field is set only by a change.** The field shows a blank part filled in (AM from the clock, say). Pressing the AM/PM it already shows changes nothing and sends nothing, so the part stays wrong and leaving goes back to the date saved before; the other letter, Up or a click on it then a letter does set it. This needs a draft with a blank part and then a change the field makes itself, which WebKitGTK's didn't for Page Up.
- **A part cleared in the field and typed again to the very digits it had** is the part the field is on, when that is known (Right to it after a handoff, say). After a click it isn't, and the keys are played from each part the field might be on (below): with 5 in the day and in the minutes, the day set again is right in one way and left as it was in the other, so it stays wrong and leaving goes back. An AM/PM letter needs no such guess: only AM/PM takes a letter.
- **Digits typed while the field has no value, in a part not known,** are checked by playing the keys over the value before them, not by seeing the part they went into. So:
  - Where the keys fit two places and one leaves a wrong part as it was, that part stays wrong and leaving goes back. Since r15 a click on a whole value is placed by where it lands, so this takes a click the measure can't place: within 2px of a part's edge, or on the text between parts (5 typed there, on a day and minutes both 5, say). Typing with the field known to be on the part sets it.
  - The click measure assumes the field draws the value as `Intl` writes it in the default locale, in the field's font, each part with 1px either side (pinned in properties.css), a year with four digits. It measures nothing when another number isn't two digits, the value doesn't fit the field, the field has a lang (Chromium draws a field in the browser's own locale whatever its lang, or an emulated locale, says; Grove sets no lang), or the field is drawn at another size than its CSS size (the browser preview's CSS zoom, where Chromium's own clicks don't land where it draws the parts). Checked in headless Chromium against every part found by clicking across the field (a datetime, a date, year 0001, and a datetime in a browser started in en-GB) and in WebKitGTK (the measured boxes drawn over the field; real clicks in en-US, en-GB, year 0001, and at the app's zoom of 120% and 83%). A field whose layout and Intl's default locale differ in part order isn't detected (the width checks can't see it). A field drawn otherwise in a way these checks don't catch (another font for its parts only) could still place a click on the wrong part. The same default-locale assumption is what the part order Grove types in has always rested on.
  - A click on a field with no whole value isn't placed (a blank part is drawn as each engine likes): it is one more key in the replay, from which the field may be on any part.
  - Past the replay's budget the per-part answer can be more cautious than the full replay: it may keep a part wrong (and leaving go back) where working out every way would have cleared it. A hundred clicks each with a digit, then the year, are written; the slowest handled event in real Chromium took a few milliseconds.
    - Review r18's model case is one: year 0001, month and minute cleared after clicks not placed, a 1 typed in each. Worked out way by way it is written (0001-01-02T08:01:37). Past the budget (forced in a unit probe) the year's short-year reading pairs with each repair on its own, so the year stays wrong and leaving goes back. Not checked natively: it needs that shape after some hundred keys.
    - The other way round, when no way at all fits, the pairs can each fit while no whole way does, so a value could be taken that working out every way would refuse. Review r18 built this only by handing the model a final value the field wasn't shown to produce (a Backspace and two 1s, three parts changed); no real sequence was found, and none was tried here.
    - A trail of more than 600 keys (about 200 clicks each with a digit while the field has no value) isn't worked out: every part is wrong and leaving goes back.
    - After a replay past the budget, keys other than the next four digits start a new trail from the value shown. A later key can then no longer tell where those earlier keys went, so a part left wrong then stays wrong until typed again.
  - The field's own handling is modelled: Backspace and Delete blank a part, Up, Down, Page Up, Page Down, Home and End set it, Left, Right, Tab and a separator after digits move, a part's digits are kept until the part is left. A field that does otherwise (a separator with no digits before it moving on) matches no way, so every part is wrong and leaving goes back.
  - A part cleared before the part stopped being known (Backspace with the part known, then a click) isn't in the keys; set again after the click, it matches no way either.
  - In WebKitGTK, Right after a full part counts as not known too, since Chromium's field may have moved on by itself.
- **End in a datetime field moves the keyboard into the note's body** (WebKitGTK, seen in r10 on e8236b3 and c80bc25; review r11 judged it to predate RY, not checked here on pre-RY code). Keys after it move the caret and type there. Not part of this round; left as found.
- **A browser reload or close with a date focused** leaves the field and starts the last flush, but the browser doesn't wait for an asynchronous save, as for any other edit. The desktop close (`freezeForClose`) waits.
- **A Base's table drawn while a cell's write waits its turn** (review r24) shows that cell as the file has it until the write lands. Leaving a cell's field rebuilds the rows (BV's focusout catch-up). With a read of a few milliseconds it wasn't seen; with a held read, a checkbox clicked after a date showed unchecked until both were written.
- **Cells' writes are ordered within one window only** (review r25). Another window's write to the same note isn't waited for. A cell's read or write that stalls stalls the later cells' writes to that note; the close's deadline then asks. A read refused during a switch is retried every 2s at most for as long as the backend serves another vault (review r26). A cell's change made from a queued record is sent by the queue's replay and retired by its accounting (review r28). A cell's change only queued, its replay failing, is reported as done: the queue keeps it and retries. A same-property change by another window is caught only when it reaches the note before the cell's write (review r29): a direct write then reports the conflict; a queued change's replay merges as any replay does, keeping the cell's line and the other version as a conflicted copy. A delete whose record removal storage refuses, followed by a restart before storage works again, still replays the record, and the based write creates the note again at the old name (review r30): the stored record is the only copy, and the backend's based write creates a missing file (`vault.rs`), which wasn't changed.
- **A Bases cell's date field taken off the page** (the base redrawn while it has focus) writes nothing, like the Properties rows. Not seen.
- **Paste into a date field** does nothing, as before. Obsidian's native field doesn't take a paste either.
- **Not checked in Obsidian itself;** its behaviour above is from its public help and forum.

## Review r1 fixes (Codex, 8c076c3: FAIL)

The three blockers had one cause: the first version read its own seeded and clamped value back from the field. It now keeps what it fills apart from what the field shows (see "What changed").

**Blocker: a leap day saved as February 28.**
- **Fixed:** a typed day is never cut. 02/29 typed before the year stays 29 and shows faint as 02/28. Typing 2028 makes it 02/29/2028, whole.
- A date that never becomes real (02/29/2027) isn't written: the field goes back to what it held.

**Blocker: a separator skipped a part.**
- **Fixed:** a separator only ends a part that has digits typed in it. Right after a part moved on by itself, it does nothing.
- So `11/03/2026` into an empty field is 2026-11-03, and `11/03/2026 09:45:00P` into an empty datetime is 2026-11-03T21:45.
- Over an existing date, slashes stay the field's own, as before.

**Blocker: an unfinished entry saved an invented date.**
- **Fixed:** leaving writes only a date whose every part was entered; anything else goes back to what the field held.
- One digit then Enter in an empty field saves nothing. So does a day typed alone (15) or `1103`.

**Should-fix: a digit its part already shows.**
- **Fixed:** when a digit changes nothing, the part is the one that already shows what was typed, if only one does. So 4 on April is the month, and the next digits fill the day.
- If the field sends no `input` event for such a digit (Chromium may not), the next key places it.

**Should-fix: focus kept off the whole block.**
- **Fixed:** `commit` marks its own input as the one writing. `render()` keeps only that input's row, and skips putting focus back only then.
- An external update, another row or a reorder redraws and refocuses as before.

**Should-fix: Backspace, Delete, Tab and Shift+Tab after Grove takes over.**
- **Fixed:** Backspace and Delete blank the part. The date shows faint and can't be saved until the part is typed again; left blank, the field goes back to what it held.
- Tab past the last part and Shift+Tab before the first move to the next or previous control.
- Found in the real app while checking this: a Space that Grove took as a separator still opened WebKitGTK's calendar on its keyup, and the calendar took the rest of the keys. A key Grove takes now also keeps its keyup from the field.

**Should-fix: the external-refresh check depended on the check before it.**
- **Fixed:** it seeds its own note (`RY outside.md`). It checks that the value was found before replacing it.

**Nit:** the part order is worked out once per field, not on every key.

**Tests that fail on 8c076c3, with real keys:**
- **`test-s1208-ry.mjs` (headless Chromium, 15 checks), 6 failing there:**
  - leap day: 2028-02-28
  - slashes into an empty date: 2026-11-10
  - colon after the hour: 0003-04-05T14:02:06
  - one digit then Enter: 2026-12-10 saved
  - 4 on April then 15: 0005-04-01
  - Tab past the end: focus on the row
- **`real-app-date.sh` (WebKitGTK in a private headless sway, 16 cases), 5 failing there:**
  - Leap: 2028-02-28
  - Slashes: 2026-11-10
  - Colon: 0003-11-10T02:02:06
  - Unfinished: 2026-12-10
  - April: 2026-12-05
  - All 16 pass now. Output: `/tmp/grove-s1208-ry-app.8khiT6` (8c076c3), `/tmp/grove-s1208-ry-app.PCZ98C` (now).
- **`dateTyping.test.ts` (22 tests), 10 failing there.** Its simulated field now has its own part limits rather than the module's `full`, and can stay silent when a digit changes nothing.

**Full run after r1:**
- tsc passes. 117 of the 123 test and posttest commands pass, with `vitest run` (2,200+ tests) and `test-s1208-ry.mjs` among them.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` also fail on main.
- `test-drawing` ("Offset embed ln fits") failed under load and passed twice alone.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** against main `7c9994f`, `package.json`'s test line conflicts. Keep both sides: main's `test-bases-view-keys`, `test-rw-day`, `test-s1208-ru` and `test-backlinks-burst`, plus RY's `test-s1208-ry`.

## Review r2 fixes (Codex, c623482: FAIL)

**Blocker: an out-of-range part was cut into a real date.**
- **Fixed:** each part keeps the number typed: a day of 39, a month of 13. Leaving writes nothing unless every part fits. The field shows the part cut to fit, faint.
- So `12/39/2026` and `13/03/2026` into an empty field save nothing, and the field goes back to empty.
- **Across the handoff from the field's own typing:** the part the field took keeps what was typed. WebKitGTK shows a typed 13 as 12, but the part stays 13.
- **Digits the field takes itself, with no handoff** (13 typed over a month and left): they are remembered as out of range too. `change` doesn't write them, and leaving puts the field back.

**Blocker: a short year saved a date centuries off.**
- **Fixed:** a year typed with fewer than four digits is unfinished, whether Grove filled it or the field did. `11/03/20` then Enter or a click away saves nothing.

**Should-fix: an empty datetime refused a time to the minute.**
- **Fixed:** seconds may be left out. `11/03/2026 09:45P` into an empty datetime saves `2026-11-03T21:45`.

**Should-fix: two writers, and a rollback taken after the first native edits.**
- **Fixed:** `typeDates` is the field's only writer. `properties.ts` no longer listens to `change` for date fields.
  - A `change` with the draft's own value waits for leaving.
  - A `change` with any other value is a calendar choice: it ends the draft and is written.
- An unfinished draft, when left, goes back to the last value saved, not to the value at the handoff. Over 2026-12-02, `1103`, Left, Backspace, then leaving keeps 2026-12-02 in WebKitGTK.
  - In Chromium the field itself writes each finished part (`change` per part), so there the last value saved is 2026-11-02 when the draft starts.
- **Real app, probed:** a temporary on-screen event log (not committed) showed two things.
  - The draft is kept until the field is left (Rolled-typed: a faint 11/02).
  - A calendar choice during it is written. The calendar opens on the draft's month, November, and the click picks the 10th, saving 2026-11-10. Leaving doesn't undo it.
  - On c623482 the same keys and clicks save 2026-11-02: the later blur put the draft's start back over the choice.
- **Also found:** WebKitGTK blurs the field when the window loses keyboard focus (here, when wtype's virtual keyboard goes away). That ends a draft.
  - I tried keeping the draft through such a blur. The field then never got a second blur, so the faint draft stayed on screen unsaved. I reverted that: leaving the window ends the draft (Known gaps).
  - The real-app Chosen case keeps its keyboard connected through the calendar click, so the draft is still live.

**Should-fix, not changed: a digit that two parts already show** (4 on April 4). When the digit changes nothing, two parts match, and neither the value nor an event tells which part the field is on.
- Picking one would sometimes fill the wrong part, so Grove leaves the part unknown and keeps following the field, as before. The next digit that changes something places it.
- Noted in Known gaps.

**Nit: unit checks now assert that nothing was written,** not only the resulting value: `written` must be `[]`.

**Tests, with real keys:**
- **`real-app-date.sh` (WebKitGTK, private headless sway, 22 cases):** six new cases.
  - Overday `12/39/2026`+Enter, Overmonth `13/03/2026`+Enter, Shortyear `11/03/20`: nothing saved.
  - Minutes `11/03/2026 09:45p` → `2026-11-03T21:45`.
  - Rolled → 2026-12-02.
  - Chosen → 2026-11-10.
  - **On c623482:**
    - Overday saves 2026-12-31, Overmonth 2026-12-03, Shortyear 0020-11-03.
    - Minutes saves nothing, Rolled saves 2026-11-02, Chosen saves 2026-11-02.
  - **Now:** all 22 pass. Output: `/tmp/grove-s1208-ry-app.aFUFjt` and `/tmp/grove-s1208-ry-app.0OErUN` (c623482), `/tmp/grove-s1208-ry-app.BnIi6b` (now).
- **`test-s1208-ry.mjs` (headless Chromium, 20 checks):** five new checks (the three nothing-saved cases, minutes, rolled).
  - On c623482, four fail: 12/39/2026 saves 2026-12-31, 13/03/2026 saves 2026-12-03, 11/03/20 saves 0020-11-03, and the minutes case saves nothing.
  - All 20 pass now.
- **`dateTyping.test.ts` (27 tests):** 9 fail on c623482.
  - The simulated field sends `change` as each engine does (WebKitGTK on leaving, Chromium per changed digit), and can make a calendar choice.

**Full run after r2:**
- tsc passes. 118 of the 123 test and posttest commands pass, with `vitest run` and `test-s1208-ry.mjs` among them.
- The five that fail (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`, `test-web-embeds`) also fail on main.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main `c8158f5`. Keep both sides.

## Review r3 fixes (Codex, 9ad54b5: FAIL)

**Blocker: an invalid edit of an existing date left another date saved in Chromium.**
- **Fixed:** typing writes nothing until the field is left. Chromium's `change` after each digit, or after each part it fills, is no longer written.
- On leaving, the field's own digits get the same checks as Grove's. An entry that is unfinished or wrong goes back to the date saved before the typing began.
- **On 2026-12-02 in headless Chromium:**
  - month `13`: the note still holds 2026-12-02 after the 1 and after leaving.
  - day `39`: the same.
  - `1103`, Left, Backspace, then leaving: 2026-12-02.
- **On 9ad54b5:** after the 1 the note holds 2026-01-02, after the 3 it holds 2026-12-03, and the Rolled case saves 2026-11-02.

**Should-fix: a calendar choice could be dropped during a draft.**
- **Fixed:** a calendar choice is told apart by how it arrives, not by its value. The field takes a value with no key down (`input` with no key between keydown and keyup).
  - Such a choice is written at once, ends the draft and clears any part marked wrong.
  - Typed values, and WebKitGTK's `change` on leaving, wait for leaving.
- **Real app:**
  - Badpick: `13` in the month, then the 15th clicked, saves 2026-12-15 (9ad54b5: 2026-12-02).
  - Chosen still saves 2026-11-10.
- **Real app, the date the draft already shows (Samepick):** the draft shows November 2, and the 2nd is clicked in the calendar.
  - GTK's calendar sends nothing for its selected day. It stays open (`Samepick-chosen.png`), and no `input` or `change` reaches the page.
  - So there is no choice to write, and leaving keeps 2026-12-02. A native field behaves the same way (Known gaps).

**Should-fix: cleared seconds came back as the old ones.**
- **Fixed:** Backspace or Delete on the seconds clears them to none. Typing the minutes again sets seconds not typed to none. A part edited alone (a day) keeps the seconds.
- Over `2026-12-02T08:15:37`:
  - `110320260945`, Backspace, `p` saves `2026-11-03T21:45` (real app, Seconds; 9ad54b5: `T21:45:37`).
  - The same without Backspace also gives `T21:45`.
  - The day typed alone then the year gives `2027-12-15T08:15:37`.

**Should-fix: a click on a wrong seconds draft went to the day.**
- **Fixed:** the click goes to the first wrong part, seconds included.
- **Also fixed:** before, seconds typed as 69 could not be wrong. A 6 fills the seconds and moves on (as in the native field), and the 9 then fell through to the native field underneath, changing whichever part that was on.
  - Now a digit where none fits (AM/PM), right after a part moved on by itself, stays with that part. 69 is refused, and a click goes back to the seconds.
  - Anywhere else such a digit is dropped.
- **Real app, Sixtynine:** `11/03/2026 09:45:69p`, a click, then `30` saves `2026-11-03T21:45:30`. On 9ad54b5 it saves `T21:45:06`.

**Nit: missing versus empty.**
- `real-app-date.sh` now reports `<missing>` when the note has no such line, so its nothing-saved checks need the line present and empty.
- The headless Chromium test already told them apart (`null` for no line). It reads through the browser's mock backend because there is no disk there (Known gaps).

**Tests:**
- **`real-app-date.sh` (WebKitGTK, private headless sway, 28 cases):** six new cases: Thirteen, Thirtynine, Seconds, Sixtynine, Samepick, Badpick.
  - On 9ad54b5 four fail: Seconds, Sixtynine, Badpick, and Samepick, which then expected the 2nd to be chosen.
  - All 28 pass now. Output: `/tmp/grove-s1208-ry-app.xUsfiF` (9ad54b5), `/tmp/grove-s1208-ry-app.o9zCTk` (now).
- **`test-s1208-ry.mjs` (headless Chromium, 22 checks):** the Rolled check now expects 2026-12-02. Two new checks for the invalid edit of an existing date (month 13, day 39), with a read after the first digit.
  - All three fail on 9ad54b5; all 22 pass now.
- **`dateTyping.test.ts` (32 tests):** 5 fail on 9ad54b5.
  - The simulated field now sends keyup after each key.
  - A calendar choice there sends `input` then `change`, and nothing for the date already shown.

**Full run after r3:**
- tsc passes. 117 of the 123 test and posttest commands pass, with `vitest run` and `test-s1208-ry.mjs` among them.
- The five main also fails stay the same.
- `test-drawing` ("Offset embed ln fits") failed under load again and passed twice alone.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main `dbcbdbf`. Keep every test command from both sides.

## Review r4 fixes (Codex, 20d7cff: FAIL)

**Blocker: Backspace on a part of an existing date, then leaving.**
- **What happened on 20d7cff:** the note kept 2026-12-02 in both engines, because `save()` skips a field that isn't valid, and a half date is `badInput`. But the field was left showing the half date.
  - In headless Chromium, `value` read "" after leaving.
  - In WebKitGTK, the month stayed blank (`/tmp/grove-s1208-ry-app.93Q2dg/Bare-away.png`).
  - The next write from anywhere else would have started from a field showing no date.
- **Fixed:** leaving a field that is empty but `badInput` (a part blanked natively) puts back the date saved before the edit, as an unfinished draft does.
  - Backspace then a digit still replaces the part (Refilled, 2026-04-02).
  - Clearing every part is a real empty value and clears the property (unit test).
- **Checks:**
  - Headless Chromium, Backspace on the day of 2026-12-02 then a click away, and the same then Enter. Mid-edit the field reads `{"value":"","bad":true}`. After leaving, the note holds 2026-12-02 and the field shows it.
  - Real app, Bare: Backspace on the month, then Enter, saves 2026-12-02 and shows 12/02/2026 (`Bare-away.png`). Cleared, the same with a click away, still passes.

**Should-fix: a calendar choice told by key timing.**
- **Fixed:** a choice is no longer "input while no key is down."
  - A keydown the field takes that changes its value (a digit, Backspace, Delete, Up, Down) marks the next `input` as typing.
  - Any other trusted `input` is a choice: a key held down, a selection before keyup, or one after Enter's listener has moved focus.
  - A mousedown clears the mark.
  - `input` and `change` sent by script (`isTrusted` false) are ignored, so they write nothing.
- **What can't be observed:** with WebKitGTK's calendar open, the page got Escape's keyup but no keydown (r2 probe). So keyboard use in the calendar can't be told from the page, only that no typing was expected. A native edit reported with no keydown before it would still count as a choice; none was seen in either engine (Known gaps).
- Badpick (2026-12-15) and Chosen (2026-11-10) still pass in the real app.
- Samepick is unchanged: GTK sends nothing for the selected day, and that isn't faked.
- **Checks:**
  - Unit test: a choice arriving while Enter is still down (no keyup), during a draft with 13 in the month, is written (2026-12-15). Script events write nothing.
  - Headless Chromium: script `input`+`change` with 2026-05-05 leaves 2026-12-02 (20d7cff saved 2026-05-05).

**Should-fix: a minute edit cleared the seconds.**
- **Fixed:** the edit tracks whether the seconds were set: typed, stepped with Up or Down, or cleared with Backspace.
  - Seconds not set go to none only when year, month, day, hour and minute were all typed in this edit, which is a full re-entry to the minute.
  - Minutes typed alone, even after re-entering the month and day, keep the seconds.
  - Backspace on the seconds still clears them.
- **Checks:**
  - Unit test: over 2026-12-02T08:15:37, `1202`, Right, Right, `45` gives `T08:45:37`. A full re-entry with the seconds stepped up by an arrow gives `2026-11-03T21:45:38`.
  - Real app, Minuteonly: the same keys save `2026-12-02T08:45:37` (20d7cff: `T08:45`).
  - Seconds and Timed (full re-entry to the minute) still give `T21:45`.

**Should-fix: the field's own 6 in the seconds, then a 9 into AM/PM.**
- **Fixed:** when the field types a part itself and Grove takes over because it is full, the hand-off now keeps that part's digits as the one just filled (`moved`). A 9 where no digit fits joins it: 69, refused, and leaving keeps the date.
- **Checks:**
  - Unit test on an existing datetime with the caret on the seconds.
  - Real app, Native69: five Rights then `69` keeps `2026-12-02T08:15:37` (20d7cff: `T08:15:06`).
- **On the year:** the rule isn't needed there. The rule is for a last part filled early by one digit, and a year is full only at four digits.
  - A fifth digit starts the year over. The one-digit year is unfinished, so nothing is saved (`110320267` into an empty date).
  - For a 24-hour datetime, whose last part is the seconds, 69 is refused and 30 accepted (en-GB unit test).

**Nit:** the picker test names and real-app comments now say what they cover.
- The unit tests are split into a choice of another day, the same date (the calendar sends nothing, so the date saved before stays), and how a choice is told.
- `real-app-date.sh`'s Samepick comment says the 2nd is clicked and nothing arrives.

**Tests, before and after (new tests copied onto a 20d7cff tree):**
- **`dateTyping.test.ts` (39 tests):** 6 fail on 20d7cff (calendar by timing, Backspace in both engines, minutes, native 69, early-filled last part). All 39 pass now.
  - The simulated field now blanks a part on Backspace and reports `badInput` for a half date.
- **`test-s1208-ry.mjs` (headless Chromium, 25 checks):** 3 fail on 20d7cff (bare away and bare Enter show "", script events save 2026-05-05). All 25 pass now.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 31 cases):** Minuteonly and Native69 fail on 20d7cff.
  - Bare's saved value passed there too, but the field showed a blank month (above).
  - All 31 pass now. Output: `/tmp/grove-s1208-ry-app.93Q2dg` (20d7cff), `/tmp/grove-s1208-ry-app.idsZAU` (now).

**Full run after r4:**
- tsc passes. 117 of the 122 test and posttest commands pass, with `vitest run` and `test-s1208-ry.mjs` among them.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main `e9cb453`.
- Keep every command from both sides.
- From main: `test-backlinks-burst`, `test-bases-picker-keys`, `test-bases-view-keys`, `test-rw-day`, `test-s1208-ru`, `test-s1208-sa` and `test-s1208-sd`.
- From this branch: `test-s1208-ry`.

## Review r5 fixes (Codex, 66215d1: FAIL)

**Should-fix: a native AM/PM letter was taken as a calendar choice.**
- **Fixed:** with no draft, a key left to the field marks typing on its way when the field may take it as a change.
  - That is any printable key (digits, and the letters for AM/PM), Backspace, Delete, Up, Down, Page Up or Down, Home or End.
  - The mark lasts until the key's keyup: the key's own `input` comes before it. So a key that changed nothing no longer leaves the mark set for a later choice.
- **On 66215d1:** in headless Chromium, `p` on AM/PM over 08:15:37 sent `input` and `change` with no mark. It was written at once, before leaving.
  - After 13 in the month, the same `change` also cleared the month marked wrong, so leaving wrote `T20:15:37` over the saved date.
- **Now:** nothing is written before leaving. `p` alone writes `2026-12-02T20:15:37` on leaving. After 13 in the month, leaving keeps `2026-12-02T08:15:37`.
- **Real app (WebKitGTK):** AmPm and AmPmBad read the note while the keyboard is still connected, then after leaving.
  - Before leaving the note holds `08:15:37`; after leaving, `T20:15:37` and `T08:15:37`.
  - They pass on 66215d1 too. WebKitGTK sends that `change` only when the field is left, and the note held `08:15:37` before leaving there as well.

**Should-fix: keyboard use of the calendar.** Observed with real keys in both engines, using a temporary on-screen event log (not committed):
- **Headless Chromium:** a click on the calendar button opens it.
  - ArrowDown in it: the field shows 2026-12-09 and sends `input`. No keydown or keyup reaches the page, and nothing is written yet.
  - Enter: the page gets Enter's keyup and `change`, and 2026-12-09 is written then. The row's Enter listener (keydown) doesn't run.
  - The same happens after 13 typed in the month: the choice is written over the part typed wrong.
- **WebKitGTK, real app (wtype's virtual keyboard in the private headless sway):** with the calendar open, the page got no key events at all.
  - Down and Return straight away did nothing. The calendar stayed on the 2nd, open.
  - After five Tabs, Down and Right did nothing. Space then worked the previous-month button.
  - The field sent `input` and `change` twice (11/02, then 11/30), with no key. Grove wrote 2026-11-30 at once, as a choice.
  - Return after it changed nothing more.
- **So in both engines, a day chosen in the calendar by keys arrives as an `input` with no keydown before it.** That is how Grove tells a choice, so it is written as one, and Enter in the calendar never reaches the row's Enter listener.
- **What the page cannot tell:** a native edit that sent `input` with no keydown before it would also count as a choice. None was seen.
- **WebKitGTK's arrow keys never moved a day here,** so the "arrow sets the mark and the choice waits" path didn't occur. If it did, the mark would now end at the arrow's keyup.

**Should-fix: 24-hour seconds typed by the field itself.**
- **Fixed:**
  - On the field's last part, a digit after the part filled early by one digit (a 6 in the seconds) is taken as its own, as Grove's draft already did. So 69 is 69, refused, whatever the field rolls it to.
  - A digit the field took that sent no `input` is placed when the field is left.
  - When nothing changed, the digit belongs to the part the field is on (if known) rather than to another part that happens to show it. Before, 69 clamped to 12 matched December's month.
- **Real app (WebKitGTK), in an en_GB locale:** the field is 02/12/2026, 08:15:37, 24-hour, seconds last.
  - The app is run a second time in the same script, with the locale compiled by `localedef` into the run's private directory and given by `LOCPATH`.
  - Five Rights to the seconds, then 69: the field shows 06, then rolls the 9 to 59.
  - Gb69 keeps `2026-12-02T08:15:37` before and after leaving (66215d1: `T08:15:59`).
  - Gb45 writes `T08:15:45`.
- **Headless Chromium:** `Emulation.setLocaleOverride` to en-GB changed `Intl`, but the field stayed en-US (12/02/2026, 08:15:37 AM). So there is no 24-hour field to type in there without relaunching the browser. The 24-hour check is in the real app and the unit tests.
- **Unit test:** the caret starts on the seconds of an existing en-GB datetime. The field rolls the 9 to 09, or changes nothing and sends no `input`; both are refused. 45 is written.

**Nit:** the r4 full-run line was a placeholder. It now reads as reported: tsc passes, and 117 of 122 commands pass.
- That placeholder slipped through because the r4 commit step ran after a failed command that should have filled it in.

**Tests, before and after (new tests copied onto a 66215d1 tree):**
- **`dateTyping.test.ts` (42 tests):** 3 fail on 66215d1 (24-hour seconds from the caret, the AM/PM letter, a key that changed nothing). All 42 pass now.
- **`test-s1208-ry.mjs` (headless Chromium, 29 checks):** four new checks, with real keys.
  - The two AM/PM checks read the note before leaving. Both fail on 66215d1, which saved `T20:15:37` before leaving, and after 13 in the month left `T20:15:37` too.
  - The two calendar-key checks (Down and Enter, alone and after 13 in the month) pass on 66215d1 as well. They record the routing above.
  - All 29 pass now.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 37 cases, 44 checks with the reads before leaving):** six new cases: AmPm, AmPmBad, Calkeys, Caldraft, Gb69, Gb45.
  - On 66215d1 only Gb69 fails (`T08:15:59` after leaving).
  - The AM/PM and calendar-key cases pass there too, for the reasons above.
  - All 44 checks pass now. Output: `/tmp/grove-s1208-ry-app.yrMTlr` (66215d1), `/tmp/grove-s1208-ry-app.Z140f8` (now). The on-screen event logs are in `/tmp/grove-s1208-ry-app.FUk4Vx` and `/tmp/grove-s1208-ry-app.5st3Bh`.

**Full run after r5:**
- tsc passes. 116 of the 122 test and posttest commands pass in the full chain, with `vitest run` and `test-s1208-ry.mjs` among them.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- `test-drawing` ("Offset embed ln fits") failed under load, as in r1 and r3, and passed twice alone. That makes 117 of 122.
- Screenshots the runs rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main `e9cb453`.
- Keep every command from both sides.
- From main: `test-backlinks-burst`, `test-bases-picker-keys`, `test-bases-view-keys`, `test-rw-day`, `test-s1208-ru`, `test-s1208-sa` and `test-s1208-sd`.
- From this branch: `test-s1208-ry`.

## Review r6 fixes (Codex, bd5535a: FAIL)

**Should-fix: a click on another part dropped a digit the field took silently.**
- **Fixed:** a click on the field first places a digit the field took that sent no `input` event, then resets what Grove knows of the field's part. A part that digit made wrong stays wrong, so leaving puts the saved date back.
- **Unit test (en-GB, caret on the seconds of 08:15:37):** the 6 shows 06, and the 9 changes nothing and sends no `input`. Then a click on the day, then leaving: 08:15:37 stays. On bd5535a it wrote `T08:15:06`.
- **Real app (WebKitGTK in the en_GB run), Gbclick:** Five Rights, then 69. The pointer then hovers over the month part and clicks it, with the keyboard still connected, then leaves.
  - The note holds 08:15:37 after the hover, after the click, and after leaving. `Gbclick-hover.png` shows the field rolled to 59 with nothing written.
  - WebKitGTK sends `input` for the rolled 9, so there the 9 is placed before the click. The case passes on bd5535a too. Neither engine produced the silent digit with real keys here: WebKitGTK rolls it, and Chromium's 24-hour layout isn't reachable (r5). So the silent case is in the unit test.

**Should-fix: the typing mark belonged to the next event, not the key that made it.**
- **Fixed:** the mark is the code of the key that made it.
  - It ends at that key's own keyup, at the `input` it marks, at any other keydown, at a click, or on leaving. Another key's keyup no longer ends it.
  - So p's `input` arriving after an earlier key's release is still typing.
  - A key left down that changed nothing can't outlast the calendar opened by a click (mousedown) or by another key (its keydown).
- **Space no longer marks typing:** it changes no date, and WebKitGTK opens the calendar on its keyup.
- **Unit test, ordering one event at a time:**
  - Right down, p down, Right up, then p's `input` and `change`, then p up: nothing is written before leaving, and leaving writes `T20:15:37`.
  - The same after 13 in the month, with 3's keyup late: leaving keeps 08:15:37.
  - Up held with no change, then the calendar opened by a click or by Alt+Down, then a choice: written at once.
  - Space down, then a choice: written at once.
  - On bd5535a the test stops at the first ordering, which writes `T20:15:37` at once: Right's keyup cleared p's mark. By the code, the ordering after 13 also writes `T20:15:37`, and Space's mark makes the choice wait for leaving.
- **Still ambiguous, and kept explicit (Known gaps):** the field's `input` carries no source. One arriving after its key's own keyup, or a native edit with no keydown before it, is taken as a choice. Neither was seen.
- **Kept:** the observed AM/PM and calendar behavior.
  - Chromium: `p` writes nothing before leaving. Down then Enter in the open calendar writes 2026-12-09 at Enter.
  - Real app: AmPm, AmPmBad, Calkeys and Caldraft pass as before.

**Nit: the Chromium calendar-key check pins both steps.**
- After Down the note must still hold 2026-12-02 and the field must show 2026-12-09.
- After Enter the note must hold 2026-12-09. The expected date is fixed, not taken from the field.
- With 13 typed first, the check also records what the field showed before the calendar opened (2026-12-02 in this run).

**Tests, before and after (new tests copied onto a bd5535a tree):**
- **`dateTyping.test.ts` (44 tests):** 2 fail on bd5535a (the click after a silent digit, the key orderings). All 44 pass now.
- **`test-s1208-ry.mjs` (headless Chromium, 29 checks):** only the calendar-key checks changed, now pinned. They pass on bd5535a and now; all 29 pass now.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 38 cases, 47 checks):** Gbclick is new, with real hover, click and typing. It passes on bd5535a as well (above).
  - All 47 checks pass now, and again after a machine reboot cleared `/tmp` (the earlier output, the bd5535a run's included, went with it). Output of the rerun: `/tmp/grove-s1208-ry-app.aCTWAq`.

**Full run after r6:** tsc passes. 117 of the 122 test and posttest commands pass.
- `vitest run` was run alone through the gate (141 files, 2236 tests pass). The chain's plain shell lacked `node_modules/.bin` on PATH, so the bare command was not found there.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- Screenshots the runs rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main `e9cb453`.
- Keep every command from both sides.
- From main: `test-backlinks-burst`, `test-bases-picker-keys`, `test-bases-view-keys`, `test-rw-day`, `test-s1208-ru`, `test-s1208-sa` and `test-s1208-sd`.
- From this branch: `test-s1208-ry`.

## Review r7 fixes (Codex, dfe539b: FAIL)

**Should-fix 1: another key's keydown ended the typing mark before its key was let go.**
- **Fixed:** keys that may edit are kept as marks, by `code` and oldest first, until each one's own keyup.
  - Shift, Alt and other modifiers, Ctrl chords, F2, Escape and Tab between parts leave the marks alone.
  - Keys that may open the calendar end every mark: Alt+Down, Alt+Up, F4, and Space outside a draft. A bare Alt is not one of them.
  - An `input` while any key is marked is typing, and uses up the oldest mark. A click, leaving or a key's own keyup ends marks as before.
  - Keys are marked whether a draft or the field takes them. Page Up in a Grove draft goes to the field, and its change now waits for leaving instead of counting as a choice.
- **Unit:** p down on AM/PM, then Shift, Alt, F2, Tab, Escape or Ctrl+Down down, then p's input and change, then p up.
  - Each writes nothing at once and `T20:15:37` on leaving.
  - After 13 in the month, each writes nothing and leaving keeps `T08:15:37`.
  - On dfe539b this test fails: Shift's keydown made p's change a choice, written at once.
  - Two keys down before either's input: both inputs are typing.
- **Still ambiguous (Known gaps):** with two editing keys down, which one made which `input` isn't known. Each is taken as the oldest's; both are typing either way.

**Should-fix 2: a click on a whole Grove draft wrote it before the field was left.**
- **Fixed:** the click hands the draft to the field unsaved. The field takes the keys again, and the date saved before stays the rollback.
  - Leaving writes the draft, or what was typed over it.
  - A part then cleared and left blank, or typed wrong (13), goes back to the date saved before.
  - A calendar choice after the click is still written at once.
  - The same click opens WebKitGTK's calendar, so opening and dismissing it no longer writes anything either.
- **Unit:** "a click starts over" now expects nothing written on the click and `2030-11-03` on leaving. A new test covers leaving, a part cleared, 13 typed and a calendar choice after the click. Both fail on dfe539b.
- **Real app, Handoff:** `1103` over 12/02/2026, the keyboard kept connected. Then the pointer hovers over the year, clicks it (the calendar opens, `Handoff-clicked.png`), Escape, and `2030` is typed into the year.
  - The note holds 2026-12-02 after the hover, after the click and with 2030 typed. Leaving writes 2030-11-03.
  - On dfe539b the click wrote 2026-11-03 (two checks fail).

**Nit: the ownership fixture sent no `code`.**
- The fixture's `down` and `up` now take a `code`.
- p down, Shift down, then p's keyup reading "P" with code `KeyP`: the mark ends, and a choice after it is written at once.
- A keyup with p's text but another code leaves p's mark, and the input after it is typing. This would fail if marks were kept by `key`.
- **Real app, AmPmShift:** p pressed on AM/PM, Shift pressed, p let go, Shift let go, through wtype's separate press and release. The note holds `T08:15:37` before leaving and `T20:15:37` after.

**Tests, before and after (new tests copied onto a dfe539b tree):**
- **`dateTyping.test.ts` (47 tests):** 3 fail on dfe539b: the two click tests and the keydown test. All 47 pass now.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 40 cases, 53 checks):** on dfe539b only the two Handoff checks before leaving fail. All 53 pass now.
  - Output: `/tmp/grove-s1208-ry-app.zo86Nd` (dfe539b), `/tmp/grove-s1208-ry-app.p6jo6V` (now).
- **`test-s1208-ry.mjs` (headless Chromium):** unchanged. Chromium moves on by itself, so it never makes a Grove draft.

**Full run after r7:** tsc passes. 117 of the 122 test and posttest commands pass, `vitest run` among them (in the chain this time, with `node_modules/.bin` on the runner's PATH).
- `test-bases-card-links` failed under load in the chain and passes alone.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- Screenshots the runs rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main `e9cb453`. Keep every test command from both sides, as listed under "Review r6 fixes".

## Review r8 fixes (Codex, 4e63323: FAIL)

**Should-fix 1: one key's input and keyup could use up another held key's mark.**
- **Fixed:** an `input` no longer uses up any mark. Each mark ends only at its own key's keyup (or a click, leaving, or an opening key). While any key is marked, every `input` is typing, whichever key made it.
- **Unit:** on the minutes, 4 and Up held. Up's input and change come first, then Up let go, then 4's input and change, then 4 let go.
  - Nothing is written until leaving, which writes `T08:04:37`.
  - After 13 in the month, nothing is written and leaving keeps `T08:15:37`.
  - On 4e63323 the test fails: Up's input used up 4's mark and its keyup ended Up's, so 4's change was a choice and wrote `T08:04:37` at once.

**Should-fix 2: a native Page Up during a Grove draft left the draft stale.**
- **Fixed:** a change the field makes itself during a draft (a trusted `input` while a key is marked) hands the draft to the field, as a click on a whole draft does.
  - The part the field changed is its own now.
  - Any other part the draft had blank or wrong goes into the wrong parts, so leaving goes back to the date saved before unless that part is typed again.
  - Grove no longer draws its old parts over the field's change.
- **Unit:** the field simulation now steps its part on Page Up. Four cases:
  - A whole draft, then Page Up, then leaving: writes what the field shows (`2026-12-03`).
  - Page Up, then Right and `15` typed by the field: `2026-12-15`, written on leaving.
  - An unfinished draft (the day cleared) over 10/09/2026, then Page Up, then leaving: back to 10/09, nothing written.
  - The same, then the day typed in the field: written on leaving.
  - On 4e63323 the test fails at the second case. Right and `15` went to the stale draft, and `15` into its year: the field showed `0015-11-03`, its month drawn back to 11.
- **Real app, Paged:** WebKitGTK's field does nothing with Page Up. No `input` comes and the month stays 11 (`Paged-pageup.png`).
  - The draft keeps the keys: `1103`, Page Up, `2030` saves nothing before leaving, and 2030-11-03 after.
  - So in the real app the handoff above isn't reached through Page Up; it is covered by the unit test. Chromium never makes a Grove draft.

**Should-fix 3: a note switch with the date field focused lost what was typed.**
- **Checked first (real app, 4e63323):** two tabs, SwitchB and SwitchA. `15` was typed into SwitchA's day, then Ctrl+Tab with the keyboard still connected.
  - Ctrl+Tab is a window-level command, so the field never sees it. The pane's editor shows the other note in the same `EditorView`, and the row is taken off the page.
  - SwitchA kept 2026-12-02, both after the switch and after the keyboard went. The typed date was lost, and SwitchB was untouched.
- **Fixed:**
  - Before a pane shows another note (`noteEditors.present`, before the outgoing state is stashed), a focused date field of that editor's note is left. It writes to that note or, if unfinished, goes back.
  - File properties does the same for its rows when another pane becomes active. That editor still shows its own note.
  - A date field already off the page writes nothing. Its row was replaced because the property changed under it (undo, the file changed on disk), so the newer value stays. And its editor may be showing another note by then, so a late blur can't write there.
- **Real app, SwitchA and SwitchC:**
  - SwitchA: `15` typed natively, then Ctrl+Tab. SwitchA holds 2026-12-02 before the switch and 2026-12-15 after it. SwitchB, now shown, keeps 2026-10-01.
  - SwitchC: `1103` as a whole draft, hover over the year, click it (the calendar opens), Escape, then Ctrl+Tab. SwitchC holds 2026-12-02 after the click and 2026-11-03 after the switch. SwitchB keeps 2026-10-01.
  - On 4e63323 SwitchA after the switch and SwitchC (twice) fail: they kept 2026-12-02.

**Nit: repeated keydowns added duplicate marks.** Marks are a set of codes, so a key held down (repeating) is one mark. A unit case checks that three repeats and one keyup leave no mark: a choice after it is written at once.

**Tests, before and after (new tests copied onto a 4e63323 tree):**
- **`dateTyping.test.ts` (49 tests):** 2 fail on 4e63323 (the held keys and Page Up). All 49 pass now.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 44 cases, 64 checks):** on 4e63323 three fail (SwitchA after the switch, SwitchC after the switch and after leaving). All 64 pass now.
  - Output: `/tmp/grove-s1208-ry-app.KLm9go` (4e63323), `/tmp/grove-s1208-ry-app.F6SSte` (now).
- **`test-s1208-ry.mjs` (headless Chromium):** unchanged; passes.

**Full run after r8:** tsc passes. 117 of the 122 test and posttest commands pass, `vitest run` among them.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main `e9cb453`. Keep every test command from both sides, as listed under "Review r6 fixes". The merge also touches `properties.ts`, which merges cleanly per the review.

## Review r9 fixes (Codex, fb9c1c4: FAIL)

**Should-fix 1: closing a split's last tab with the date field focused lost what was typed.**
- **The path:** Ctrl+W on a group's only tab, or a tab move that empties its group, collapses the split. That goes straight to `noteEditors.drop`, which stashed the note and destroyed the view without `present`'s blur.
- **Fixed:** `drop` leaves a focused date field of that editor's note first (`leaveDate`, as `present` does since r8). It writes to that note or, if unfinished, goes back.
  - File properties is covered at the same point: its rows are registered to the editor whose note they show, so `leaveDate` finds a focused row there too.
  - The note is stashed after the write, so its undo history has the date. The note shown next is not touched.
- **Chromium, `test-s1208-ry.mjs`, two new checks (inline Properties and File properties):**
  - A split with note b on top and note a below, a's date focused. `15` is typed into its day, then Ctrl+W.
  - It checks that a is written 2026-12-15, b keeps 2026-10-01, one group is left showing b, and that Ctrl+Z in a takes the date back to 2026-12-02.
  - On fb9c1c4 both fail: a kept 2026-12-02. Both pass now.
- **Real app, Split (WebKitGTK):** SplitB is open, then "Split down" puts SplitA alone in the bottom pane.
  - The day is hovered and clicked, then Escape. `15` is typed natively, then Ctrl+W with the keyboard still connected. The split collapses to SplitB (`Split-panes.png`, `Split-hover.png`, `Split-closed.png`).
  - SplitA holds 2026-12-02 before Ctrl+W and 2026-12-15 after it. SplitB, now shown, keeps 2026-10-01. Ctrl+Z in SplitA takes it back to 2026-12-02.
  - On fb9c1c4 "SplitA after Ctrl+W" fails (kept 2026-12-02); the rest pass.
- A tab dragged out of its group (the other way to collapse a split) goes through the same `drop`; it wasn't driven separately.

**Should-fix 2: a part a handed-over draft left wrong couldn't be set by the field.**
- **The path:** after a handoff, a blank or wrong part stays in the wrong parts. A later AM/PM letter or Up in the field makes an `input` with no digit before it, so nothing cleared the part, and leaving went back to the date saved before.
- **Fixed:**
  - The field's value is tracked across every trusted `input` (`seen`), not only the draft's.
  - A typed `input` with no digit before it (a step or a letter) clears every part it changed: the field's part is whole and in range then.
  - Digits typed natively already cleared their part; a new draft's AM/PM letter now clears the day period too, and so does Up or Down on it.
  - The field is greyed while a part is wrong, and ungreyed once it is right.
  - **The handoff's comparison:** a value that can't be read (a part cleared) now counts as changing no part, rather than every part. A field that ends a draft half empty then keeps every blank part wrong, instead of taking them all as its own.
- **Unit (`dateTyping.test.ts`), one new test, four cases after a handoff with Page Up:**
  - The other AM/PM letter in the field: the part is right, the field ungreyed, leaving writes `T21:45`.
  - Leaving without a change: back to the date saved before.
  - The hour's digits typed natively, then a new draft `30p`: leaving writes `T22:30`.
  - A part the draft had wrong (the day cleared), then Up on the day in the field: leaving writes `2026-12-03T08:15:37`.
  - On fb9c1c4 the test fails; it passes now.
- **Known gap:** pressing the AM/PM the field already shows changes nothing and sends nothing, so it can't set the part. See "Known gaps".

**Nit: mark lifetime depends on each key's own keyup.** Not changed: ending a mark any earlier would undo r8's fix, where one key's `input` and keyup used up another held key's mark. The two orderings that would go wrong (a keyup the page never gets, a key's `input` after a click or an opening key ended its mark) are under "Known gaps". Neither was seen in either engine.

**Tests, before and after (new tests copied onto a fb9c1c4 tree):**
- **`dateTyping.test.ts` (50 tests):** 1 fails on fb9c1c4 (the handoff correction). All 50 pass now.
- **`test-s1208-ry.mjs` (headless Chromium, 31 checks):** the 2 split checks fail on fb9c1c4. All 31 pass now.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 45 cases, 69 checks):** on fb9c1c4 one fails (SplitA after Ctrl+W). All 69 pass now.
  - Output: `/tmp/grove-s1208-ry-app.OnXWFh` (fb9c1c4), `/tmp/grove-s1208-ry-app.SyVxTC` (now).

**Full run after r9:** tsc passes. 117 of the 122 test and posttest commands pass, `vitest run` and `test-s1208-ry.mjs` among them.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- `test-bases-card-links` failed under load in the chain and passes alone.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main `e9cb453`. Keep every test command from both sides, as listed under "Review r6 fixes".

## Review r10 fixes (Codex, e8236b3: FAIL)

**Should-fix 1: a part cleared in the field after a handoff and set again was compared against no value.**
- **The path:** clearing a part leaves the field with no value. The r9 code took that empty value as the one before the next `input`, so a correction that made the field whole again changed "nothing", and leaving went back. Digits had the same gap: the value before a digit was the empty one.
- **Fixed:** the value the field last held (`seen`) is kept only while it is whole. An empty value no longer replaces it, so a part set again is told by comparing with the last whole value. A digit typed into a cleared field is placed against that value too.
  - **An AM/PM letter** that makes the field whole sets AM/PM even when it is the one shown before the clear, since only AM/PM takes a letter. Pressing the one already shown, without a clear, still sends nothing (see "Known gaps").
- **Unit, five tests after a handoff with AM/PM wrong:**
  - AM/PM cleared, then p: ungreyed, written on leaving.
  - Cleared, then a (as before): written.
  - With the day also left blank in the draft: AM/PM cleared and set is right, the day stays wrong, leaving goes back.
  - A numeric part: the day cleared in the field, then 5: written.
  - The nit's click (below).
  - On e8236b3, four fail: p, a, the day's 5 and the click. The case with the day still wrong passes on both, as it should.

**Should-fix 2: a day past its month's end was forgotten at a handoff when another part was wrong.**
- **Fixed:** a wrong part (`off`) now includes a day past its month's end, so it is listed with the other wrong parts at a handoff. The fallbacks that added the day only when no other part was wrong are removed (a click on an unfinished draft goes on at the first wrong part, now including that day).
- **Unit, two tests:** 02/31/2026 09:45 with AM/PM blank (shown February 28), Page Up steps the month in the field, then p.
  - Leaving goes back to the empty value. On e8236b3 the test fails before leaving: after p the field is no longer greyed, the day not kept as wrong, so leaving would take the clamped March 28.
  - The day then stepped in the field: written (passes on both).

**Should-fix 3: a browser reload or close lost a date still focused.**
- **Fixed:** `beforeunload` leaves a focused date field (`leaveDate()` with no editor: any registered date field) before its flush, so the typed date enters the note's save.
- **Chromium:** 15 typed into a date's day, then the browser's own reload (`Page.reload`) with the field focused. Every write to that note is recorded in sessionStorage as it is sent (the browser mock keeps notes in memory only).
  - Now 2026-12-15 is written as the page goes. On e8236b3 nothing was written for that note.
- The desktop app's close goes through `freezeForClose`, unchanged.

**Nit: a click after a handoff dropped the grey.** `reset` now sets the grey from the wrong parts instead of removing it, and the wrong parts are cleared before it where they end (leaving, a calendar choice). A click after a handoff keeps the field greyed while a part is wrong (unit test above).

**Nit: key-release documentation** is kept as in r9 ("Known gaps").

**Real app (WebKitGTK, private headless sway):**
- **Recleared (new):** on `when: 2026-12-02T08:15:37`, click, Escape, six Rights to AM/PM, Backspace (the field has no value), then p, the keyboard still connected. Nothing is written before leaving, then 2026-12-02T20:15:37. It passes on e8236b3 too: with no handoff no part is wrong, so this is the native path kept working with the new `seen` (`Recleared-typed.png` shows PM selected).
- **No handoff in WebKitGTK:** Page Up does nothing in its field here (r8), so the handoffs above are reached only in the unit tests.
  - A probe tried End instead, after 023120260945 typed into an empty datetime. On both trees End took the keys out of the field: the six Rights and p that followed moved the caret in the note's body and typed a p there ("Body lpine."). The date wasn't written.
  - So End reaches no handoff either. End leaving the field is the same before and after this change and wasn't looked into further. The probe was dropped, as it edits the body.

**Tests, before and after (new tests copied onto an e8236b3 tree):**
- **`dateTyping.test.ts` (57 tests):** 5 fail on e8236b3: p, a, the day's 5 and the click after a handoff, and the day past its month's end. All 57 pass now.
- **`test-s1208-ry.mjs` (headless Chromium, 32 checks):** the reload check fails on e8236b3. All 32 pass now.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 46 cases, 71 checks):** all pass on both trees. The real app reaches no handoff (above), and its close is the desktop path, not the browser's unload.
  - That run also had the End probe (72 checks), since dropped: `/tmp/grove-s1208-ry-app.wjr0L9` (e8236b3), `/tmp/grove-s1208-ry-app.Kl7A7P` (now). Rerun now without it, all 71 pass: `/tmp/grove-s1208-ry-app.1Vcpnl`.

**Full run after r10:** tsc passes. 117 of the 122 test and posttest commands pass, `vitest run` and `test-s1208-ry.mjs` among them.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main `c4f2f6d`. Keep every test command from both sides, as listed under "Review r6 fixes".

## Review r11 fixes (Codex, c80bc25: FAIL)

**Should-fix 1: a part set again to the value it had was credited to no part, or to the wrong one.**
- **The path:** after a handoff left the day wrong on 12/05 08:05:37, the day cleared in the field and 5 typed again. The value came back the same as the last whole one, so nothing "changed". Backspace had forgotten the part, and both the day and the minute show 5, so the day stayed wrong and leaving went back.
- **Fixed: the writer keeps the part the field is on (`kind`)** while that is known, and credits a digit to that part even when the value comes back unchanged.
  - Learned from a digit, or from the one part a handoff changed.
  - Kept by Backspace, Delete, a step (Up, Down, Page Up, Page Down) and an AM/PM letter.
  - Moved by Left, Right, Tab and Shift+Tab. Moving onto AM/PM loses it (a letter there is told by its key, not by the part).
  - Lost on a click and on any other key. Also lost after a full part in a field that isn't on its last part: Chromium moves on by itself then, and which part the field is on can't be told.
  - Unknown, a digit that changes one part is that part's (as before). One that changes nothing and matches exactly one part is that part's. Otherwise the parts it changed are marked wrong, not guessed.
- **Several native edits while the field has no value:** each digit is placed on the part the field is on, in the remembered whole value (`seen`), so the comparison when the value returns is against what was typed part by part. It is no longer read as one change by the last digit.
  - If the part is not known when such a digit is typed (after a click), what it set can't be checked. When the value returns, every part is marked wrong and the field stays greyed; leaving goes back. A step or an AM/PM letter that makes the field whole does the same.
- **A step in the field ungreys only the part the field is on,** when it is known; unknown, only a step that changed one part ungreys it (as before).
- **Unit fixtures that changed:** four earlier tests stepped or cleared a part right after a click, which now leaves the part unknown. They now move to that part with Right (or six Rights to AM/PM) first, as a keyboard user does. What they check is unchanged.
- **Unit, five tests** (after a handoff to 12/05 08:05:37 with the day wrong, except the last):
  - Right to the day, Backspace, 5: written as 2026-12-05T08:05:37.
  - A click, Backspace, 5: the part is unknown and two parts show 5, so it stays greyed and leaving goes back (see "Known gaps").
  - Day and month cleared, Left, 1 in the month, Right, 05 in the day: written as 2026-01-05T08:05:37. On c80bc25 the 5 was credited to the month, so it went back.
  - The same with 13 in the month: greyed, leaving goes back.
  - Without a handoff, on 12/02 08:15:37: a click, Backspace, Right, Backspace, Left, 1, Right, 05. The value comes back as 01/05 but the 1 went into an unknown part, so every part is wrong and leaving goes back.

**Should-fix 2: a second handoff could drop an AM/PM still wrong.**
- **The path:** a handoff left AM/PM wrong; a new draft then read AM from the field's fallback, and a second handoff's `off` asked only whether the draft's AM/PM was blank. It wasn't, so the flag was lost and the fallback AM taken.
- **Fixed:** `off` checks the wrong-parts set first for every part, AM/PM included, so a flag survives a new draft, a second handoff and a click.
- **Unit, two tests** (AM/PM left wrong, then 10 in the hour natively and a draft from the minute):
  - A second handoff (Page Up) keeps AM/PM wrong: greyed, leaving goes back.
  - A click goes on at AM/PM, and p there sets it: written as 2026-12-03T22:03.

**Nit: the reload check counts writes.** It records every `writeNote` (path and due) from after the note has settled, and asserts exactly one, of 2026-12-15 to that note, during the reload and none before it.

**Nit: End moving the keyboard into the note body** is kept as a known gap, not fixed this round, as asked.

**Real app (WebKitGTK, private headless sway):**
- **Twocleared (new):** the last unit case above typed by keys on `when: 2026-12-02T08:15:37`. The field shows 01/05/2026 08:15:37 greyed (`Twocleared-typed.png`), nothing is written before leaving, and leaving keeps 2026-12-02T08:15:37.
- It passes on c80bc25 too. There the old rule credited the 5 to the month, which read as wrong, so it also went back. It guards the new rule in the app; it doesn't tell the trees apart.
- The handoffs in should-fix 1 and 2 aren't reached in WebKitGTK (Page Up does nothing in its field, r8), so they are checked in the unit tests only.

**Tests, before and after (new tests copied onto a c80bc25 tree):**
- **`dateTyping.test.ts` (64 tests):** 5 fail on c80bc25: Right then 5, the month and day each set again, the unknown-part case, the second handoff and the click then p. All 64 pass now.
- **`test-s1208-ry.mjs` (headless Chromium, 32 checks):** all pass on both. The old code also wrote once on reload; the check now shows it.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 47 cases, 73 checks):** all pass on both trees: `/tmp/grove-s1208-ry-app.ZyL8YT` (c80bc25), `/tmp/grove-s1208-ry-app.KwdDH6` (now).

**Full run after r11:** tsc passes. 117 of the 122 test and posttest commands pass, `vitest run` and `test-s1208-ry.mjs` among them.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main `c4f2f6d`. Keep every test command from both sides, as listed under "Review r6 fixes".

## Review r12 fixes (Codex, 73cad76: FAIL)

**Blocker: a short year could escape the check after the field moved on by itself.**
- **The path (Chromium, December 5):** 1 in the day, Right, Backspace on the year (no value), Left, 05 in the day. Chromium moves on to the year. On the next digit, 2, Grove tried to take over, found no value to read, and gave up without placing the digit. The field showed 0002-12-05, and leaving wrote it.
- **Fixed:** with no value to take over, the digit goes to the field in a part not known. It is checked like the other digits typed while the field has no value (below): 2 fits only the year, as a year of one digit, so the year is wrong.
- **Chromium (real keys, every write to the note counted):**
  - 2 then: the field shows 0002-12-05 greyed. Leaving goes back to 2026-12-05 with no write.
  - 2027 then: one write, 2027-12-05, on leaving.
  - On 73cad76 both fail. With 2, 0002-12-05 is written. With 2027, the year stays wrong and leaving goes back.
  - This is also the browser check of the field's own movement the nit asked for: Right, Left and a full day moving on to the year are Chromium's, and the value it shows is read back.

**Should-fix: a click followed by a valid repair went back.**
- **The cause:** r11 marked every part wrong after digits typed into a part not known while the field had no value.
- **Fixed:** what is kept now is the digits themselves.
  - Each run of digits (no other key between) is kept until the field has a value. Then it is looked for in that value, as the field takes digits: from some part on, a full part moving on to the next.
  - Every way the runs could have gone in is tried: one place each, a later run over an earlier, each part that changed set by some run.
  - A part is right only if every way sets it right. It is wrong if any way sets it wrong, or if it changed and no way sets it. A year needs four digits, and a lone 0 that the field shows as 01 has only begun its part.
  - A run found nowhere leaves every part wrong, so leaving goes back. This is how 13 shown as 12 is refused.
  - A part no run touched keeps what it had before the digits.
- **The check runs again at each digit while the run goes on.** In the real app WebKitGTK shows a value again at a day's first 0 (01). The r12 probe showed this: an on-screen log of the field's events, in a scratch copy of the app only. Until the 5 arrives, the 1 and the 0 could each be the month or the day.
- **After a full part and Right (or Tab),** the part is unknown. That covers the review's keyboard path, and a valid day typed there now saves.
- **Unit (`dateTyping.test.ts`):**
  - After a click, month and day cleared, then 1 and 05: written as January 5. The same with no input for the 0: written too.
  - The same with 1 and 02: written as January 2. This is the review's regression.
  - 1 and 0 only: greyed, leaving goes back.
  - 13 and 05, shown as December 5: greyed, leaving goes back.
  - A full month (11), Right, the day cleared, 05: written as November 5.
  - After a handoff, a click, then 7 in the day (one part changed): written. This is the click-unknown valid save the nit asked to keep.
  - The fixtures now show the day's 0 as 01, as WebKitGTK does, where the r11 versions left the field empty.

**Nit: fixtures that feed the tracker with Right.** Those stay. Alongside them are now:
- an explicit click case that saves (above);
- the Chromium check of real movement across a full part (blocker above);
- the real-app cases below.

**Real app (WebKitGTK, private headless sway):**
- **Twocleared:** now expects January 5 written on leaving, after nothing written before.
- **Twobad (new):** the same keys with 13 in the month. Greyed, nothing written, and leaving keeps December 2.
- **Navcleared (new):** 11 in the month, Right, Backspace on the day, 05. Nothing before leaving, then November 5.
- **On 73cad76:** Twocleared fails (it went back), Twobad passes, and Navcleared passes. Navcleared passed there because WebKitGTK gives the field its value back at the 0 (no run was kept then). The r12 code needed the "begun" rule for it: before it, Navcleared and Twocleared both went back (first r12 run, `/tmp/grove-s1208-ry-app.qmmrHk`).

**Tests, before and after:**
- **`dateTyping.test.ts` (72 tests):** all pass now.
  - 5 fail on 73cad76: January 5, January 5 with no input for the 0, January 2, and both short-year cases.
  - 7 fail on c80bc25: the four r11 tests still in the file (the r11 unknown-part test is replaced by the ones above), plus January 5, January 2, and 13 and 05.
- **`test-s1208-ry.mjs` (headless Chromium, 34 checks):** all pass now. On 73cad76 the two new checks fail.
- **`real-app-date.sh` (WebKitGTK, 49 cases, 77 checks):**
  - All pass now: `/tmp/grove-s1208-ry-app.Dm1nuE`.
  - On 73cad76, Twocleared fails: `/tmp/grove-s1208-ry-app.pwMSCF`.

**Full run after r12:** tsc passes. 116 of the 122 test and posttest commands pass in the chain, `vitest run` and `test-s1208-ry.mjs` among them.
- `test-bases-card-links` failed under load: its own `scrollIntoView` found no element yet. It passed alone, all 10 checks. That makes 117 of 122.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main `c4f2f6d`. Keep every test command from both sides, as listed under "Review r6 fixes".

## Review r13 fixes (Codex, 921493f2: FAIL)

**What changed: the keys are replayed, not the digits placed one by one.** r12 let each run of digits go in any part on its own, so a run could be credited to a part it can't have reached. Now:
- While the part the field is on isn't known, every key the field takes is kept (a trail), with the value before it.
- When the field has a value again after having none, the keys are played over that value from each part the field might have been on. This is done twice: moving on after a full part (Chromium) and staying (WebKitGTK).
  - Backspace and Delete blank a part. A step (Up, Down, Page Up, Page Down, Home, End) sets it. Left, Right, Tab and a separator after digits move. Digits gather until the part is left, and the field shows them cut to the part's range.
- A way counts only if every part comes out as the field shows it. In such a way:
  - a part typed is right if what was typed fits;
  - a part stepped is right;
  - a part not reached keeps what it had.
- **Combining the ways:**
  - Wrong in any way: wrong.
  - Right in one: right.
  - No way at all: every part wrong.
  - When every way ends on the same part, that part is known again and the trail ends.
- r12's runs and its 4096 cap are gone; at most 14 ways are played (each part × 2 engines).

**Blocker: 13 in the month saved as December when the minutes showed 13.**
- **The path (WebKitGTK, `when: 2026-12-02T08:13:37`):** click the month, clear month and day, 13 in the month (shown 12), Right, 05. r12 credited 13 to the unchanged minutes and wrote 2026-12-05T08:13:37.
- **Fixed:** played from the minutes, the keys would blank the minutes and seconds and set the seconds to 05. The value shows neither, and the day changed with nothing reaching it, so that way doesn't count. Played from the month, the month is typed 13, shown 12: wrong.
- **Real app, Twobad13 (new):** nothing written before leaving, and the note keeps 2026-12-02T08:13:37. The note's file time is the same before and after, so there was no write at all. On 921493f2 it fails: 2026-12-05T08:13:37 written.
- **Unit:** the same keys, greyed, and leaving goes back.

**Should-fix 1: a digit taken back with Backspace was still counted.**
- Backspace in the replay blanks the part, and the next digits start it again. So 1, Backspace, 2 in the month, Right, 05 is February 5.
- **Real app, Twofixed (new):** written as 2026-02-05T08:15:37 on leaving. On 921493f2 it went back.
- **Unit:** the same, written.

**Should-fix 2: a step that filled a blank part counted as no evidence.**
- A step sets its part in the replay.
- **Real app, Twostep (new):** 1 in the month, Right, Up in the blank day. WebKitGTK set the day to 1, and 2026-01-01T08:15:37 was written on leaving. On 921493f2 it went back.
- **Unit:** the same, written.

**Should-fix 3: a repair lost to the day/minute collision.**
- **The case:** after a handoff with the day wrong, a click, Backspace, 5. The day set again is right in one way (the keys went in the day), and the day is kept as shown in the other (they went in the minutes). Either way nothing shown is wrong, so the day counts as set and the December date is written on leaving.
- r11 and r12 kept it wrong. The unit test now expects the write.
- 1 then 0 on January 1 stays greyed (the day only begun), as r12 had it.

**Nit: Chromium writes counted before leaving.** Both short-year checks now record the note's writes before the click away and require none, as well as the count after it.

**Tests, before and after (new tests copied onto a 921493f2 tree):**
- **`dateTyping.test.ts` (75 tests):** all pass now. 4 fail on 921493f2: the minutes at 13, Backspace then 2, the step, and the collision after a handoff.
- **`test-s1208-ry.mjs` (headless Chromium, 34 checks):** all pass now and on 921493f2. The tighter count holds there too: its only write was already on leaving.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 52 cases, 84 checks):**
  - All pass now: `/tmp/grove-s1208-ry-app.8yiywN`.
  - On 921493f2, Twobad13 (written, both checks), Twofixed and Twostep fail: `/tmp/grove-s1208-ry-app.afW4S3`.

**Full run after r13:** tsc passes. 117 of the 122 test and posttest commands pass, `vitest run` and `test-s1208-ry.mjs` among them.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main. Keep every test command from both sides, as listed under "Review r6 fixes".

## Review r14 fixes (Codex, 8479b08d: FAIL)

**Blocker: typing in the minutes cleared a day still wrong.**
- **The path (WebKitGTK, `when: 2026-12-02T08:01:37`):** click the day, Backspace, a lone 0 (shown 01: the day begun, wrong). Then click the minutes, Backspace, 1 (shown 01, as they were). The value is 12/01 08:01 both before and after.
  - Played from the day, the 1 set the day right. Played from the minutes, it left the day as it was: wrong.
  - r13 counted a part right in one way as right, so the day was cleared and December 1 written.
- **Fixed:** a part is right only if every way sets it right. One that some way leaves as it was stays as it was, so an error still standing stays. This is the rule r12 had; r13's looser rule was taken for the handoff collision (below), and that was the unsafe part.
- **Real app, Dayminute (new):** one keyboard throughout, with the minutes clicked between, so the field isn't left.
  - `Dayminute-begun.png` shows the day at 01, greyed. `Dayminute-typed.png` shows the minutes selected, still greyed.
  - Nothing is written before leaving, the note keeps 2026-12-02T08:01:37, and its file time is the same after leaving.
  - On 8479b08d it fails: 2026-12-01T08:01:37 written.
- **The day really repaired, Dayrepair (new):** the same 0, then Backspace and 1 with no click. The field is still on the day, so it is set, and 2026-12-01T08:01:37 is written on leaving.
- **Unit:** both, the same way.
- **The r13 collision test is back to r12's expectation:** after a handoff with the day wrong, a click, Backspace, 5 on a day and minutes both 5 stays greyed, and leaving goes back. The review asked for this.

**Should-fix: a click while the field had no value dropped the keys before it.**
- **The path:** Twocleared with a click on the (blank) day in place of Right. The click started a new trail from December 2 with only the day's keys, which can't give January 5, so leaving went back.
- **Fixed:** while the field has no value, a click doesn't end the trail. It is one more key, from which the field may be on any part, and the replay tries each.
  - More than three such clicks aren't tried: every part is wrong.
  - With a value, a click ends the trail as before.
- **Real app, Twoclick (new):**
  - `Twoclick-month.png` shows the month 01 selected and the day blank (WebKitGTK's faint placeholder 11).
  - Nothing is written before leaving, then 2026-01-05T08:15:37.
  - On 8479b08d it fails: it went back to December 2.
- **Unit:** the same, written.

**Nit: Twostep checks the exact date.** 2026-01-01T08:15:37, as in the unit test (WebKitGTK sets a blank day stepped Up to 1).

**Tests, before and after (new tests copied onto an 8479b08d tree):**
- **`dateTyping.test.ts` (78 tests):** all pass now. 3 fail on 8479b08d: the minutes after a begun day, the click while blank, and the handoff collision.
- **`test-s1208-ry.mjs` (headless Chromium, 34 checks):** all pass (unchanged this round).
- **`real-app-date.sh` (WebKitGTK, private headless sway, 55 cases, 91 checks):**
  - All pass now: `/tmp/grove-s1208-ry-app.TXSNRq`.
  - On 8479b08d, Dayminute (written, both checks) and Twoclick fail: `/tmp/grove-s1208-ry-app.nA0AOR`.
  - A first run meant for 8479b08d ran the current tree by mistake (a `cd` dropped from the run script; `/tmp/grove-s1208-ry-app.2WwyWW`); it was rerun in the 8479b08d tree.

**Full run after r14:** tsc passes. 115 of the 122 test and posttest commands pass in the chain, `vitest run` and `test-s1208-ry.mjs` among them.
- `test-drawing` failed under load and passed alone (21 checks), as in earlier rounds. That makes 116.
- `test-bases-card-links` failed in the chain and again alone. It stops at "List embedded: a notice when the found note cannot be loaded" after 87 passes, the same on this tree, on 8479b08d and on `c6fd9f4` (before RY). So it isn't this branch. It passed alone in r12.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main. Keep every test command from both sides, as listed under "Review r6 fixes".

## Review r15 fixes (Codex, 59028d9d: FAIL)

**Blocker: a step the field ignored was credited.**
- **The path (WebKitGTK, `when: 2026-12-02T08:13:37`):** clear month and day, 13 in the month (shown 12), Page Up (WebKitGTK does nothing), Right, 05.
  - The replay took Page Up as setting the month, so the month read as right and leaving wrote 2026-12-05T08:13:37.
  - In the real app it did: Twobadpage on 59028d9d wrote that value.
- **Fixed:** in the replay a step either set its part or was ignored, and both are tried. In the ignored way the month is still 13, wrong, so it stays wrong.
  - A step that filled a blank part (Twostep) still counts, since the ignored way leaves that part blank, which isn't what the field shows.
- **Real app, Twobadpage (new):** greyed, nothing written before or on leaving, and the note's file time is the same. On 59028d9d it fails.
  - Since this round the click on the month is placed (below), so here the month is known and its 13 kept wrong without the replay.
- **Unit:** the same keys with the click not placed (the fixture's click carries no position), so through the replay.

**Should-fix 1: a click back on the day couldn't be told from one on the minutes.**
- **Fixed: a click on a whole value is placed by where it lands.**
  - The value is written as `Intl` writes it in the field's locale and measured in the field's font, from the left of its content box (`partSpans`).
  - Each part is given 1px either side in properties.css, for every date part, with none on the text between and on the wrappers. That is the spacing Chromium draws by default, so its look is unchanged. Without it, the measure drifted about 2px a part in Chromium: a click in the middle of the seconds landed on the ":" and the field went to the month.
  - A click more than 2px inside a part sets the part the field is on. Elsewhere the part isn't known, as before.
  - Escape now keeps the part, since WebKitGTK opens its calendar on a click and Escape closes it.
- **Checked in both engines:**
  - **Headless Chromium (new check, both a datetime and a date):** every part clicked in its measured middle, then Up. The field stepped that part each time.
  - **WebKitGTK:** a scratch copy of the app drew the measured boxes under the field (`/tmp/grove-s1208-ry-app.KRVsEk/Probe-minute.png`). Each box sits within about 2px of its digits. The harness's minutes point was moved from x 748 to 745, nearer the middle of its part.
- **Real app:**
  - **Dayclick (new):** the day begun with 0, then a click on the day again, Escape, Backspace, 1. Nothing written before leaving, then 2026-12-01T08:01:37. On 59028d9d it fails (it went back).
  - **Dayminute:** still writes nothing. The click is placed on the minutes, so the 1 is theirs and the day stays wrong.
- The r13 handoff fixture uses a click with no position (unit), so it stays greyed, as r14 left it. The same keys with a placed click are the Dayclick and Dayminute pair.

**Should-fix 2: a fourth click while blank threw the edit away.**
- **Fixed:** the replay carries a set of states forward key by key, with alike states merged, so repeated clicks add no ways. r14's three-click limit is gone. The only limit is now 5000 distinct states at once, beyond which every part is wrong.
- **Real app, Twoclick4 (new):**
  - Month 1, then four clicks on the blank day, each followed by an Escape in the same key stream, then 05.
  - Nothing written before leaving, then 2026-01-05T08:15:37.
  - On 59028d9d it fails (it went back).
- **Unit:** the same, written.

**Tests, before and after (new tests copied onto a 59028d9d tree):**
- **`dateTyping.test.ts` (80 tests):** all pass now. 2 fail on 59028d9d: the ignored Page Up, and the four clicks.
- **`test-s1208-ry.mjs` (headless Chromium, 36 checks):** all pass now. On 59028d9d the new click check can't run (no `partSpans` there).
- **`real-app-date.sh` (WebKitGTK, private headless sway, 58 cases, 98 checks):**
  - All pass now: `/tmp/grove-s1208-ry-app.ixE54a`.
  - On 59028d9d, Twobadpage (written, both checks), Dayclick and Twoclick4 fail: `/tmp/grove-s1208-ry-app.8Xys83`.

**Full run after r15:** tsc passes. 117 of the 122 test and posttest commands pass, `vitest run`, `test-s1208-ry.mjs` and `test-bases-card-links` among them.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main. Keep every test command from both sides, as listed under "Review r6 fixes".

## Review r16 fixes (Codex, 33e46a04: FAIL)

**Blocker: the replay's state cap dropped a valid edit spread over several parts.**
- **The path (`when: 2026-12-02T08:15:37`):** the year cleared from a part not known, then a click and a digit in each of month, day, hour and minute (1, 2, 3, 4) while the year is blank, then a click on the year and 2027. That is 2027-01-02T03:04:37.
  - The replay held a state for every place each digit might have gone. It passed 5000 before the finished value could rule them out, so every part was marked wrong and leaving went back.
  - In the real app it did: Spread (new) on 33e46a04 kept 2026-12-02T08:15:37.
- **Fixed: the replay keeps only what can still matter.**
  - **Outcomes, not values:** a part's value is kept as what it comes to in the finished value: not reached, not shown, shown but wrong, or right. A part left as it was, matching and not wrong before, counts as right. This is exact, since a later key sets a part without regard to what it held, and the final value is known when the replay runs. Routes that put different digits in parts that end up the same are one state.
  - **Grouped by place:** states are grouped by where the field is (part, digits typed into it, engine). A key that sets no part shares its group's outcomes without copying them; a click shares one set across all seven parts.
  - **Bounded work:** each replay stops at 40,000 outcome sets looked at, after which there is no way (every part wrong, leaving goes back). The old 5000-state cap is gone.
- **Real app, Spread (new):** a click at the month's left edge (Grove doesn't place it), Right, Right, Backspace, then the four clicks and digits (Escape after each click), then the year and 2027, on one keyboard throughout. Nothing written before leaving, then 2027-01-02T03:04:37.
- **Unit:** the same keys, with clicks that carry no position, are written.

**Should-fix 1: the click measure was trusted outside the layout it was checked in.**
- **Fixed: `partSpans` measures nothing, so a click isn't placed, when:**
  - a number isn't written at the width the field draws it (a year 4 digits, every other part 2). A year before 1000 is the case found: Intl writes 1, the field draws 0001.
  - the value measured doesn't fit inside the field's content box.
  - the field has a lang of its own. Chromium draws a date field in the browser's own locale whatever the field's lang says; Grove sets none.
- **A second finding while checking it:** Chromium also ignores an emulated locale (CDP `setLocaleOverride`) for the field's layout, though Intl follows it. The field follows the locale the browser starts in. This isn't specific to the measure: the part order Grove types in has always rested on Intl's default locale being the field's.
- **Covered with clicks located without the helper:**
  - **Headless Chromium:** a datetime, a date, the year-0001 datetime, a field with lang en-GB, and a datetime in a second browser started in en-GB (`LANGUAGE`/`LC_ALL`). See "Nit" for how each check works.
  - **Real app, Earlyyear (new):** `when: 0001-12-02T08:15:37`, a click on the hour (located from a screenshot), 11. Written 0001-12-02T11:15:37.
  - **Real app, Gbdayclick (new):** Dayclick in the en-GB layout (the day first). Written 2026-12-01T08:01:37.

**Should-fix 2: work per key wasn't bounded.**
- **Fixed:** the budget above bounds each replay, and every group looked at counts against it too. The replay stops at once when the budget runs out or no state is left; before, it walked the remaining keys.
- **Measured (unit, in the gate):** the year cleared, then 12 or 40 clicks each with a digit (on AM/PM, which takes none), then a click and 2027 in the year. Both recover: written, nothing greyed, and the slowest key took 2.9ms at 40.
  - Before the grouping, 12 pairs already ran out of the budget (about 23ms at the slowest key) and went back.
  - On 33e46a04 all three of these tests fail: the five-click blocker path and both long edits go back.

**Nit: the Chromium check now finds each part without the helper.**
- It clicks every 3px across the field's content box, then presses Up (the part that changed is the one clicked) and Down. A click that stepped two parts at once (a week: the calendar button) counts as on no part.
- It asserts:
  - the parts found are the layout's, in order (written out in the test);
  - measured, `partSpans` gives the same parts, and every click more than 2px inside a measured part stepped that part;
  - for the short year and the lang field, nothing is measured.

**Tests, before and after (new tests copied onto a 33e46a04 tree):**
- **`dateTyping.test.ts` (83 tests):** all pass now. 3 fail on 33e46a04: the spread edit, and the two long edits.
- **`test-s1208-ry.mjs` (headless Chromium, 39 checks):** all pass now. On 33e46a04 the year-0001 and lang checks fail: its `partSpans` measured both, and placed by them.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 103 checks):**
  - All pass now: `/tmp/grove-s1208-ry-app.dV5jHG`.
  - On 33e46a04 Spread fails (kept the old datetime): `/tmp/grove-s1208-ry-app.BWmgtt`.
  - My first run reused an existing case's name (Shortyear) for the new short-year note, which broke both. The new case is Earlyyear; the two runs above are after the rename.

**Full run after r16:** tsc passes. 117 of the 122 test and posttest commands pass, `vitest run` and `test-s1208-ry.mjs` among them.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main. Keep every test command from both sides, as listed under "Review r6 fixes".

## Review r17 fixes (Codex, 3d201caf: FAIL)

**Blocker: running out of the replay's budget threw away a valid edit.**
- **The path (`when: 2026-12-02T08:15:37`):** the year cleared from a part not known, then a hundred times a click on AM/PM and a 0 (AM/PM takes no digit) while the year is blank, then a click on the year and 2027. That is 2027-12-02T08:15:37.
  - At the end of the budget, every part was marked wrong, so leaving went back.
  - In the real app it did: Hundred (new) on 3d201caf kept 2026-12-02T08:15:37.
- **Fixed: past the budget, the ways aren't known; that isn't proof the edit is wrong.**
  - The exact replay runs as before, within the budget (below).
  - If the budget runs out, a second, bounded replay decides instead. For each place the field may be, and for each part and each thing it may come to (left as it was, not shown, shown but wrong, right), it keeps only what each other part may come to alongside it, as four bits.
    - This is a fixed amount per place, however many keys come.
    - An outcome that leaves another part not shown in every way is dropped.
    - Of the rest, a part wrong in any outcome is wrong, and one right in every outcome is right; otherwise it stays as it was.
    - A part with no outcome left means no way at all, so every part is wrong.
  - Pairs don't keep a third part together, so this covers more ways than the real ones. It can only err toward wrong (a part kept wrong, leaving goes back), never toward writing a value the keys couldn't give. Two forced-fallback unit tests check this both ways: the r15 Page Up keys (still wrong, nothing written) and the Twoclick4 keys (written).
- **Real app, Hundred (new):**
  - The year is cleared: a click on the year, Escape, then on one keyboard a click 1px inside the year's left edge (Grove doesn't place it), Escape, Backspace. The shot shows the year blank and highlighted.
  - Then a hundred clicks on AM/PM, each followed by Escape and a 0, then the year and 2027. The clicks are timed against the keyboard's start, so a hundred cycles don't drift.
  - Nothing is written before leaving. On leaving, 2027-12-02T08:15:37 is written.
  - A finding while building it: in WebKitGTK, a click at a part's edge only focuses that part while one keyboard stays connected. With separate short wtype calls, no part was focused, so Backspace did nothing and the year was never cleared (my first two runs).
- **Unit:** the long-edit fixture now runs 12, 40 and 100 pairs. The 100-pair run goes past the budget, is written, and its slowest key is under 50ms.
- **Headless Chromium (new, "RY hundred"):** the same path with real clicks and keys. It goes past the budget, isn't greyed, and is saved as 2027-12-02T08:15:37.

**Should-fix 1: click placement assumed unscaled geometry and matching locales.**
- **CSS zoom (the browser preview's zoom):** `partSpans` now measures nothing when the field is drawn at another size than its CSS size (box width against CSS width, more than 0.5px apart). No click is placed.
  - Why not scale the measure: under CSS zoom, Chromium's own clicks in the date field don't land where it draws the parts. In probes at 144%, part targets were about 5px off, and parts after the year didn't take clicks at all. No measure of the drawing would place those clicks right.
  - Headless Chromium checks zoom in and zoom out (Grove's zoom level ±2): nothing measured.
- **The desktop app's zoom is the webview's own** (Ctrl+= and Ctrl+-). It scales the drawing and the clicks alike, and the CSS size matches, so measuring goes on.
  - Real clicks at 120% and 83% (parts located from screenshots at each zoom):
    - Zoomday and Zoomoutday: Dayclick, with the click back on the day placed, written as December 1.
    - Zoomminute and Zoomoutminute: the click on the minutes, placed there, so the day begun with 0 stays wrong and nothing is written.
- **Year 0001:** the year is measured as four digits, as both engines draw it.
  - **Real app, Earlyday (new):** Dayclick on `when: 0001-12-02T08:01:37`. The click back on the day is placed, and 0001-12-01T08:01:37 is written. This is the review's lost-repair path.
  - Chromium's short-year check now expects the measure, and it matches the parts found by clicking.
- **The ambiguous fallback, exercised:** Real app, Dayedge (new). This is Dayclick, but the click back on the day lands 1px inside its left edge, which Grove doesn't place. The 1 may be the day's or the minutes' (already 01), and one of those ways leaves the day begun with 0. So it stays wrong: nothing is written, and leaving goes back. This is the intended cautious answer, kept under Known gaps.
- **Part order differing between the field and Intl at similar width** still isn't detected; it's kept under Known gaps. I tried a rule that refuses a placement contradicted by later keys, and dropped it: it couldn't be shown safe in every case.

**Should-fix 2: the budget didn't count all the work, and settling is synchronous.**
- **Counted now (budget 20000 per replay, down from 40000):**
  - every way scanned by a click's union;
  - the copy when a group first takes ways from another;
  - every way merged, or rewritten by a key that sets a part;
  - each group as it is expanded;
  - each way in the final evaluation.
- The budget is checked per group, not per key, and the replay stops as soon as it runs out. The fallback is a fixed amount of work per place per key.
- **Measured in the real interaction path:** in headless Chromium, timing listeners (capture and bubble) on keydown, input and mousedown ran during the hundred-click edit. Across 212 events the slowest took 5.8ms; the test fails above 16ms (one frame). The unit limit per key dropped from 100ms to 50ms. The 40-pair trail, which runs out of the budget part way, stays under it too.
- Settling is still synchronous. It is bounded by the budget, and the measurement above is the evidence that it doesn't hitch.

**Tests, before and after (new tests copied onto a 3d201caf tree):**
- **`dateTyping.test.ts` (86 tests):** all pass now.
  - 4 fail on 3d201caf: 12 and 100 pairs and the two forced-fallback tests. All four stop on reading `replay`, which 3d201caf doesn't export (`replay.out` is checked before the value), so the unit run doesn't show the old behaviour. The real app does (below).
- **`test-s1208-ry.mjs` (headless Chromium, 42 checks):** all pass now.
  - On 3d201caf: short year, zoom in and zoom out fail, and the hundred block stops with an error because there is no `replay`.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 117 checks):**
  - All pass now: `/tmp/grove-s1208-ry-app.v9gWxH`.
  - On 3d201caf, Hundred and Earlyday fail (115 pass): `/tmp/grove-s1208-ry-app.5xTNSO`. In Hundred the shots show the year blank, then every part greyed after 2027, and the old value back on leaving.
  - The zoom cases and Dayedge pass on both, as expected: the webview's zoom was already fine, and Dayedge's answer is unchanged.

**Full run after r17:** tsc passes. 116 of the 122 test and posttest commands pass, `vitest run` and `test-s1208-ry.mjs` among them.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` and `test-web-embeds` fail; they also fail on main.
- `test-drawing` failed in the full run (a wait for an offset embed to fit timed out). It passes alone, 21 checks.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main. Keep every test command from both sides, as listed under "Review r6 fixes".
- **Cleanup:** sway, the app, Vite and the pointer were stopped by the scripts.


## Review r18 fixes (Codex, 53f7ceca: FAIL)

**Should-fix 1: past the budget, every later settle walked the whole trail again, with no bound.**
- **The path:** the Hundred edit, then Up again and again in the year with nothing clicked. On 53f7ceca each Up re-settled the whole growing trail through the fallback, so total work grew with the square of the steps.
- **Fixed:**
  - **The trail ends once decided.** After a replay past the budget, if every place the field may be agrees on the part, the field is on it and the trail ends, as an exact replay that agrees does.
  - **Otherwise it gets four more digits.** The trail is played again for at most the next four digits, the most a part takes. Those may still tell where its keys went: in Twoclick4, 0 alone leaves open whether the 1 was the month's or the day's, and 5 after it settles it.
    - Any other key, or a fifth digit, starts a new trail from the value shown, with the parts wrong then.
    - So a trail run past the budget is replayed at most four more times.
  - **A trail keeps at most 600 keys.** Past that, which way the keys went isn't worked out: every part is wrong and leaving goes back. The four digits after a fallback don't count against the cap. This bounds the fallback walk: 5.4ms at 603 keys in a unit probe (7.4ms at 993).
  - **Per event:** one exact replay within the budget, plus at most one fallback over at most 604 keys.
- **Measured after the fallback, not only the first repair:**
  - **Unit:** the long edits (10, 40, 100 and 195 clicks with a digit) are now followed by Up fifty times, then leaving.
    - No replay runs during the steps (`replay.runs` is unchanged).
    - The stepped value is written: 2077-12-02T08:15:37.
    - The slowest event, steps and leaving included, is under 50ms.
    - 195 pairs (590 keys) is the cap's worst case.
  - **Headless Chromium ("RY hundred"):** after 2027, Up fifty times with nothing clicked; Chromium had moved on to the hour, so the hour steps. Leaving is timed too. Results:
    - no replay during the steps;
    - the stepped value saved, not greyed;
    - slowest of 315 events 6.1ms (5.7ms in an earlier run), under 16ms. On 53f7ceca the same steps took up to 12.7ms (8.6ms in an earlier run).
  - **Real app, Hundred extended:** after 2027, Up thirty times in the year on the same keyboard. Nothing is written before leaving, then 2057-12-02T08:15:37.

**Should-fix 2: the exact replay could overshoot its cutoff, and the final sums weren't charged.**
- **Fixed: work is charged before it is done, and what the balance can't pay for isn't done.**
  - A click charges each group's ways before scanning them, and stops when the balance runs out.
  - A merge charges its copy and union first, and skips both if they don't fit.
  - A key that sets a part charges the rewrite first.
  - Each finished way is charged for its map, a look per part and the part it ends on (`kinds.length + 2`) before it is made, so the per-part and cursor checks after are paid for.
- With every sum charged, ten clicks with a digit still fit the budget and twelve no longer do. The exact long-edit fixture is now 10 pairs.

**Nit: timing missed leaving, and the tests read the export before the behaviour.**
- The Chromium timing now covers leaving, from blur's capture to the focusout after it. The sample is read after the click away.
- Both fixtures check the saved value before anything from `replay`, so an old checkout shows its behaviour first. In the unit run on 53f7ceca, the four long edits write 2077 and stay under 50ms, then fail only at `replay.runs`, which that tree doesn't export.

**Notes for judgment (recorded under Known gaps):**
- **Model case** (year 0001, month and minute cleared after clicks not placed, a 1 in each): a unit probe confirms the reviewer's trace. Exact replay writes 0001-01-02T08:01:37; with the budget forced to nothing, the year stays wrong and leaving goes back. It wasn't checked natively, since reaching the fallback takes some hundred keys first. Recorded as the fallback being more cautious, which is the direction it is allowed to err in.
- **Accepting a value exact replay refuses:** only when no whole way fits at all, and only shown with a final value handed to the model. No real sequence was tried. The claim in these notes is now "errs toward wrong whenever some way fits".

**Tests, before and after (new tests copied onto a 53f7ceca tree):**
- **`dateTyping.test.ts` (88 tests):** all pass now. On 53f7ceca: 83 pass, 5 fail. The four long edits fail at `replay.runs` after their saved value and timing pass. The 600-key test fails because there is no cap there, so the value is written.
- **`test-s1208-ry.mjs` (headless Chromium, 42 checks):** all pass now. On 53f7ceca: the hundred check fails only on `runs` (it saves 2077 correctly), and the run stops before the last spans check. That leaves 40 passes.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 117 checks):** all pass now (`/tmp/grove-s1208-ry-app.HJdsCq`). Its shots show the year blank, 2027 typed, 2057 after the thirty Ups, and 2057 kept after leaving. On 53f7ceca all 117 pass too (`/tmp/grove-s1208-ry-app.oys6LL`): the old code wrote the right value and only spent more per event.

**Full run after r18:** tsc passes. 116 of the 122 test and posttest commands pass (counted with tsc as 117 of 123 before r19), `vitest run` and `test-s1208-ry.mjs` among them.
- Five fail on main too: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- `test-bases-card-links` failed in the chain and once alone, at "a notice when the found note cannot be loaded" after 107 passes (`scrollIntoView` found no link yet). Then all 112 passed alone on this tree, as they did on `c6fd9f4` (before RY). So it is load flakiness, not this branch.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main. Keep every test command from both sides, as listed under "Review r6 fixes".
- **Cleanup:** sway, the app, Vite and the pointer were stopped by the scripts. The throwaway probe test file was deleted.

## Review r19 fixes (Codex, bbb7d3c1: FAIL)

**Blocker: a digit AM/PM ignored could make a wrong day right, and February 1 was written.**
- **The trace:** 2026-12-02T08:15:37, the month and day cleared, 2 in the month, a click on the still-blank day (not placed), 0 there (a lone 0 shown as 01: the day is wrong), Right five times to AM/PM, then 1, which AM/PM ignores.
- **Natively, on bbb7d3c1 it went wrong in both engines, by two different paths:**
  - **WebKitGTK (real app, new case Ignored):** the field shows 02/01/2026 with AM/PM focused. Nothing is written before leaving, then 2026-02-01T08:15:37. This is the reviewer's path.
    - The 1 changed nothing.
    - With the part not known, a digit that changed nothing was credited to "the one part showing it", the day.
    - That cleared the day's wrong flag.
    - It wasn't only the handoff after a fallback: the unit trace fails the same way with every way worked out. There, the 0 is placed in the day, Right×5 leaves the part not known, and the 1 starts a plain trail.
  - **Chromium (new check "RY ignored"):** after the 0 the field still has no value. Right sets the lone 0 as 01 as it leaves the day, in an `input` and `change` while Right is down.
    - Right wasn't a key that marks typing, so that `input` was taken as a calendar choice.
    - It was written at once, ungreyed.
    - This predates r18 too.
- **Fixed, with two small rules:**
  - **With AM/PM in the field, a digit that changed nothing tells nothing.** AM/PM takes no digit, so the digit may have gone there. It isn't credited to the one part showing it, and a wrong part stays wrong.
    - In fields without AM/PM (dates, 24-hour times) nothing else takes a digit without changing it, so there the rule stays: a 4 on April.
  - **Left, Right and Tab mark typing,** as Backspace or Up do. Leaving a part with a digit pending sets it, so the `input` that follows is typing, checked like any other. A calendar choice is still an `input` with no such key down.
- **Tests (each fails on bbb7d3c1):**
  - **Unit, three tests:**
    - the reviewer's trace with every way worked out;
    - the same past the budget, which is the reviewer's handoff;
    - Chromium's order, where the 01 arrives on Right. That one asserts greyed and nothing written before leaving.
    - All end with the date saved before and nothing written.
  - **Chromium, "RY ignored":** before leaving the field shows 2026-02-01T08:15:37 greyed, and nothing is written. On bbb7d3c1 it wasn't greyed and February 1 was saved.
  - **Real app, Ignored:** nothing is written before leaving or after. On bbb7d3c1, February 1 was written on leaving.

**Nit: the Chromium timing could pass without timing the field's blur.**
- Leaving the field is now kept apart from the other timings: the date field's blur, from capture to its `focusout`.
- The check requires exactly one such sample, under 16ms. It was 1.1ms; the slowest of all 315 events was 6.2ms.

**Tests, before and after (new tests copied onto a bbb7d3c1 tree):**
- **`dateTyping.test.ts` (91 tests):** all pass now. On bbb7d3c1 the three new tests fail. On 53f7ceca, two of them fail as well, along with r18's five.
- **`test-s1208-ry.mjs` (headless Chromium, 43 checks):** all pass now. On bbb7d3c1, "RY ignored" fails, and the run stops there.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 119 checks):** all pass now (`/tmp/grove-s1208-ry-app.Zdc0Zi`). On bbb7d3c1, 118 pass and Ignored fails (`/tmp/grove-s1208-ry-app.hzi2qX`).

**Full run after r19:** tsc passes. 117 of the 122 test and posttest commands pass, `vitest run`, `test-s1208-ry.mjs` and `test-bases-card-links` among them.
- The five that fail also fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main, which now also holds SP. Keep every test command from both sides, as listed under "Review r6 fixes".
- **Cleanup:** sway, the app, Vite and the pointer were stopped by the scripts. The throwaway Chromium probe was deleted.

## Review r20 fixes (Codex, 42487382: FAIL)

**Blocker: r19's AM/PM rule threw away a real day repair.**
- **The path:** the Ignored trace through the lone 0 in the day (February 1 shown, the day wrong, December 2 saved). Then:
  - a click just inside the day's left edge (on the day natively, but Grove doesn't place it);
  - Escape, then 1 in the day.
- **What went wrong:** the value didn't change. r19 let nothing that changes nothing count in a field with AM/PM, so the day stayed wrong and leaving went back to December 2.
- **Fixed: Grove now knows when the field is on AM/PM, instead of distrusting every unchanged value:**
  - **Known on AM/PM:** when Right or Tab moves the field there from a part known, or after a click well inside it. Kept by the keys that keep a part (Backspace, Up, a letter, Escape). Left from there is the part before it.
    - A digit there is no part's: nothing changes and nothing is credited.
  - **Otherwise** an unchanged value names the one part showing the digit again, as before r19. A digit typed after a click Grove can't place, which changes nothing, is the day's when only the day shows it. When where it went truly isn't known, the repair matching what the field shows is kept.
- **The r19 trace still writes nothing, with every way worked out and past the budget:**
  - The replay of the 0 finds the field on the day, so Right five times puts it on AM/PM (known), and the 1 there is ignored.
  - **Past the budget:** the fallback's places include some that no way reaches (a part with nothing it may come to that shows as shown). They made the places disagree, and the part was lost.
  - Now the part is known when every place that some way reaches agrees on it.
  - The trail still ends only when every place agrees, so Twoclick4's 5 can still settle its month. Until then the keys still go to it: up to four digits, and any other key ends it, with no new trail while the part is known.
- **Tests (each fails on 42487382):**
  - **Unit, three tests:**
    - the repair after the lone 0;
    - the same past the budget;
    - the repair after the 1 on AM/PM. That one checks the AM/PM 1 sets nothing and the day 1 does.
    - Each writes 2026-02-01T08:15:37 on leaving.
  - **Chromium, "RY refixed":** the Ignored keys, then a click 1px inside the day's left edge, Escape and 1. February 1 greyed and December 2 saved before leaving, then 2026-02-01T08:15:37.
  - **Real app, Refixed:** the same on one keyboard, with the click at the day's edge as in Dayedge. December 2 after the 1 on AM/PM and before leaving, then 2026-02-01T08:15:37 on leaving. Its shot shows the day focused (01, blue) and the date greyed before leaving.
  - The r19 Ignored checks still pass in all three.

**Nit: the Chromium Ignored check now requires the state before leaving.** After the 1 on AM/PM, the field must show 2026-02-01T08:15:37 greyed while the note still holds 2026-12-02T08:15:37. Refixed requires the same after the 1 in the day.

**Tests, before and after (new tests copied onto a 42487382 tree):**
- **`dateTyping.test.ts` (94 tests):** all pass now. On 42487382 the three new tests fail.
- **`test-s1208-ry.mjs` (headless Chromium, 44 checks):** all pass now. On 42487382 Refixed fails (December 2 kept), and the run stops there. Slowest of the Hundred's 315 events: 5.7ms.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 122 checks):** all pass now (`/tmp/grove-s1208-ry-app.7NyBbY`). On 42487382, 121 pass and Refixed fails: December 2 was kept, as the reviewer traced (`/tmp/grove-s1208-ry-app.ST8P5t`).

**Full run after r20:** tsc passes. 117 of the 122 test and posttest commands pass, `vitest run`, `test-s1208-ry.mjs` and `test-bases-card-links` among them.
- The five that fail also fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main. Keep every test command from both sides, as listed under "Review r6 fixes".
- **Cleanup:** sway, the app, Vite and the pointer were stopped by the scripts.

## Review r21 fixes (Codex, ed5ea515: FAIL)

**Blocker: after a click Grove doesn't place, Right to AM/PM, then a digit there could still repair the wrong day.**
- **The path:** Refixed (the Ignored keys, then a click just inside the day's left edge, then Escape), but with Right five times before the last 1.
  - The field is on AM/PM, which ignores the 1.
  - Grove knew nothing of where the field was after the click, so the Rights moved nothing it knew.
  - On leaving, the unchanged digit was credited to the day, the one part showing 1. 2026-02-01T08:15:37 was written.
  - Natively on ed5ea515 both engines wrote it (Chromium "RY rerouted", real-app Rerouted).
- **Fixed: a click Grove doesn't place still tells where the field may be.** From the measured spans:
  - A click not well inside a part may be on either part beside it. At the day's left edge, that's the month or the day; at AM/PM's left edge, the seconds or AM/PM.
  - A click well inside AM/PM is AM/PM.
  - These candidates replace r20's AM/PM flag. Left, Right and Tab move them, as they move a known part (Right from a known seconds gives AM/PM), and the keys that keep a part keep them.
- **The rule for a digit that changed nothing, with the part not known:** it is credited to the one part showing it only if the field may be on that part, and may not be on AM/PM.
  - With nothing narrowed down (a field Grove doesn't measure), only in a field with no AM/PM.
  - **Refixed:** the month or the day, so the day, and February 1 is written.
  - **Rerouted:** after five Rights, the seconds or AM/PM. The 1 is no part's, the day stays wrong, and leaving goes back to December 2.
  - **A click at AM/PM's edge, then 1:** the seconds or AM/PM, the same.
  - **The cost:** a repair to the very digit a part shows, after a click Grove can't measure in a field with AM/PM, isn't taken (under Known gaps).
- **Unit tests now measure clicks as Grove does.** The fake field has a box; `measured` gives the page a canvas measuring 8px a character, and a computed style. So a click lands at a place in the drawn value (`click(x)`, with `span(part)`).
- **Tests (98 unit tests):** the r20 cases click 1px inside the day's left edge and still write February 1, including past the budget and after the 1 on AM/PM. Four new cases each fail on ed5ea515:
  - Right five times before the 1, with every way worked out;
  - the same past the budget;
  - a click at AM/PM's left edge, then 1;
  - a click not measured, then 1.
  - All four end with December 2 and nothing written.
- **Native:**
  - **Chromium "RY rerouted"** (45 checks): before leaving, February 1 greyed and December 2 saved; December 2 after. On ed5ea515 February 1 was saved.
  - **Real app, Rerouted** (125 checks): December 2 after the 1 on AM/PM and before leaving, and after. The shot shows AM/PM focused and the date greyed, then 12/02/2026 after leaving. On ed5ea515 it wrote 2026-02-01T08:15:37 on leaving.
  - Refixed and Ignored still pass in both.

**Tests, before and after (new tests copied onto an ed5ea515 tree):**
- **`dateTyping.test.ts` (98 tests):** all pass now. On ed5ea515 the four new tests fail.
- **`test-s1208-ry.mjs` (headless Chromium, 45 checks):** all pass now. On ed5ea515 "RY rerouted" fails, and the run stops there. Slowest of the Hundred's 315 events: 6.3ms.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 125 checks):** all pass now (`/tmp/grove-s1208-ry-app.MMLzZS`). On ed5ea515, 124 pass and Rerouted fails (`/tmp/grove-s1208-ry-app.6g2Ops`).

**Full run after r21:** tsc passes. 116 of the 122 test and posttest commands pass in the chain, `vitest run` and `test-s1208-ry.mjs` among them.
- The five that fail also fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- `test-bases-card-links` stopped after 87 checks in the chain, the load flake noted before. Alone, all 112 passed.
- Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main. Keep every test command from both sides, as listed under "Review r6 fixes".
- **Cleanup:** sway, the app, Vite and the pointer were stopped by the scripts.

## Review r22 fixes (Codex, 02f5040a: FAIL)

**Blocker: a native window close with a date still focused.**
- **Fixed as asked:** the close's flush leaves a focused date first (`leaveDate()` in `main.ts`, in the callback `flushForClose` runs before the editors flush; written inline so `saveLoss.test.ts`'s checks of that call still match). A whole, right date is written into its note and saved by that flush; an unfinished or wrong one goes back and writes nothing.
- **The old path did not lose it, as far as we can tell.**
  - `freezeForClose` already blurs the focused element before it shuts the edit gate (`quitFlush.ts`, from S1208 RA). The blur finishes the date, and the commit is then pending.
  - The close flushes again while anything is pending, and the window is destroyed only once clean. If it is not clean, the handoff record keeps the commit.
  - **Native evidence, Closed (below):** the window closes, and 2026-12-15 is on disk, on 02f5040a and now alike.
  - The change makes the date reach the first flush rather than relying on the freeze's blur.
  - Main (bce0f076) wasn't tried: RY's date writer isn't there, and the freeze's blur is.
- **Real app (en_GB run, day first), Closed and Closedbad:** the private sway now binds Alt+F4 to closing the focused window, as a desktop does.
  - **Closed:** the day clicked, 15 typed, then Alt+F4 on the same keyboard. Nothing is on disk while typing. The window closes (the app exits), and the note holds 2026-12-15.
  - **Closedbad:** the app again, then 39 in the day (not a day) and Alt+F4. The window closes, and the note keeps 2026-12-02.

**Should-fix: a datetime typed from keyboard focus lost its first digit.**
- **Fixed: focus from a control before the field puts it on its first part.** Both engines do this for Tab, and for Enter on the property's name. It is read from the focus event's `relatedTarget` preceding the field in the page.
  - So 2 over February 10 changes nothing and is the month's. Grove takes the 0 at the day, and 2032026 writes February 3.
  - **Not followed:** focus from a control after the field (Shift+Tab: where it lands wasn't checked in WebKitGTK), focus again while focused (WebKitGTK sends it when the value is set), focus after a mousedown, and focus with no control before (the window focused again).
- **Natively, WebKitGTK's own Tab and Shift+Tab move between the field's parts, not out of it.**
  - A real-app probe: after a click and Escape, Shift+Tab went to the month and Tab to the day.
  - So the real Tab-in comes from the property's name: a click on it, then Tab.
- **Tests:**
  - **Unit, "Tab into the field, then 2032026 over February 10":** February 3. On 02f5040a it fails.
  - **Chromium, "RY tabbed":** a click on the name, Tab (the field is focused), then 2032026. The field shows 2026-02-03T08:15:37, not greyed, and it is written on leaving.
  - **Real app, Tabin:** the same. 2026-02-10T08:15:37 on disk before leaving, then 2026-02-03T08:15:37. On 02f5040a the note kept 2026-02-10T08:15:37: the reviewer's trace, natively.
- **A click on a literal (the colon), then Right, then a repair (reasoned, not probed).** Corrected in r23: the claim that a mismatch between where Chromium put the click and the parts Grove takes it to be beside can only withhold credit was wrong.
  - An unchanged digit is credited only to a candidate showing it.
  - A digit that went to a part that isn't a candidate changes that part, unless it shows the same digit. Then nothing changed, and a candidate showing that digit too is credited, wrongly (see Known gaps).
  - Where no candidate shows it, the repair isn't taken and leaving goes back.

**Nit: greyed after the last digit.**
- A digit with no input event by its own keyup changed nothing, and is now placed at that keyup, not at the next key or on leaving. The field shows at once whether it is whole.
  - Only the key that typed it counts, so with keys rolled over, an earlier key's keyup doesn't place a later digit.
- **Chromium:** after the last 1, Refixed is no longer greyed and Rerouted still is.
- **Unit:** every r20/r21 case checks the same after its last digit.

**Tests, before and after (new tests copied onto a 02f5040a tree):**
- **`dateTyping.test.ts` (99 tests):** all pass now. On 02f5040a four fail:
  - the Tab-in test;
  - the three r20 repairs, which are now greyed-checked at the 1's keyup (on 02f5040a the field stays grey until leaving).
- **`test-s1208-ry.mjs` (headless Chromium, 46 checks):** all pass now. On 02f5040a, Refixed fails its new greyed check (still grey after the 1), and the run stops there. Slowest of the Hundred's 315 events: 6.2ms.
- **`real-app-date.sh` (WebKitGTK, private headless sway, 133 checks):** all pass now (`/tmp/grove-s1208-ry-app.bDzZ6V`). On 02f5040a, 132 pass and Tabin fails (`/tmp/grove-s1208-ry-app.1z7h5Z`). Closed and Closedbad pass there too (above).

**Full run after r22:** tsc passes.
- **In the chain, `vitest run` failed:**
  - two `saveLoss.test.ts` checks of main.ts's close call, which the first form of this change (a named flush function) didn't match;
  - `bases/edge.test.ts`'s 50ms sort ceiling (52.3ms under load).
- **After writing the call inline:** `vitest run` passes alone (2291 tests). So does the real app again (133 checks, Closed and Closedbad included).
- `test-math-typing` and `test-bases-search` failed under load in the chain and pass alone.
- The five that fail on main fail here too: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- **Everything else passes, `test-s1208-ry.mjs` and `test-bases-card-links` among them.** Screenshots the run rewrote were restored.

**Integration (not done now, as asked):** `package.json`'s test line conflicts with main. Keep every test command from both sides, as listed under "Review r6 fixes".
- **Cleanup:** sway, the app, Vite and the pointer were stopped by the scripts. The throwaway real-app probes ran from a scratch copy of the script's setup.

## Review r23 fixes (Codex, 3a7fc0d4: FAIL)

**Blocker: a finished Bases date lost on close while its row's note is read.**
- **Fixed in `bases/cells.ts`:** each cell commit is tracked work (`trackWork`, as a rename's link updates are) from the moment it is accepted until its write is done, or fails.
  - **What that means for the close:** it waits for the commit before its first flush (`flushForClose` awaits `workSettled`) and counts it as unsaved until then. That includes a commit accepted by the freeze's own blur: the next check finds it pending and flushes again. The handoff keep isn't tried while it runs; the close asks instead. A vault switch waits for it the same way.
  - **A loaded note's cell edit carries the user event `tracked.property`** (it was `input.property`), so the shut gate lets it through. A change refused anyway is now an error the cell reports, not a silent `false`.
  - **Behaviour otherwise:** nothing else reads that user event. Unloaded notes are written through `writeVaultNote` as before. The label in the close's dialog is `“due” in Note.md`.
  - The writer is BV's Bases code. Local main (1a1a3872) hasn't changed `cells.ts`, `editGate.ts` or `quitFlush.ts` since this branch's base.
- **Tests, Chromium (RY bases).** A Base's table, closed through `bindCloseFlush` with main.ts's flush, pending check and freeze on a stand-in window. The note on disk is read when the window is destroyed.
  - **Unopened:** the note isn't loaded, and its read is delayed by a second during the close. 15 is typed in the day and the cell is still focused at the close. On disk at destroy: 2026-12-15.
  - **Loaded:** the note is open in another tab. The close's first drain is held while 15 is typed in the cell; the freeze then blurs it with the gate about to shut. On disk at destroy: 2026-12-15.
  - **On 3a7fc0d4:** on disk at destroy, Unopened 2026-12-02 (its write came after), and Loaded 2026-12-02 (its change refused by the shut gate).
- **Main without RY (by reading, not run):** there, Chromium's field sends `change` as soon as a part is typed, so the cell commits while typing, not at the close.
  - **Unopened:** the same untracked read-then-write follows. A close within that read's time can still destroy the window first, so the race exists on main, with a shorter window.
  - **Loaded:** its queued write runs a microtask after the `change`, long before any freeze, so the second route needs RY's hold-until-leaving.
  - **WebKitGTK** writes a date only on blur on main too, so both routes apply there as here.

**Should-fix: typing over a read-only Bases timestamp.**
- **Fixed:** `typeDates` does nothing with a key while the field is read-only, so the field's own read-only handling is all there is. Nothing assigns to the value then, nothing greys, and there is no draft to keep on leaving.
- **Tests:**
  - **Unit:** a read-only field showing February 10, a click well inside the month, then 2032026. It still shows February 10, not greyed, and nothing is written. On 3a7fc0d4 it fails.
  - **Chromium (RY bases):** a Base with the modified-time column. The note's mtime is February 10, 08:15:37: the browser mock stamps a note with `Date.now()`, which is set for its creation. A real click on the month, then 2032026 as keys. The cell still shows 2026-02-10T08:15:37 while focused and after leaving, and the note is unchanged. On 3a7fc0d4 the cell showed 2026-02-03T08:15:37 while focused: the reviewer's trace. Nothing was written there either; leaving put it back.
  - **Not checked in the real app:** WebKitGTK's own read-only field isn't exercised. Grove's handler now returns before any key there in both engines.

**Nits:**
- **Keyup is timed:** the Chromium Hundred probe now times keyup with keydown, input and mousedown. Slowest of its 470 events: 8.4ms (6.3ms on 3a7fc0d4 with the same probe).
- **Corrected claim:** r22's note that a wrong click candidate can only withhold credit was wrong. After a click on a literal, if the field is in fact on another part and the digit changes nothing, a candidate that already shows that digit is credited. The next digit could then start Grove's draft in the wrong part. The claim is corrected above and listed under Known gaps. No ordinary route to it was found: Chromium's click on a literal goes to a part beside it, the candidates.

**Tests, before and after (new tests copied onto a 3a7fc0d4 tree):**
- **`dateTyping.test.ts` (100 tests):** all pass now. On 3a7fc0d4 only the read-only test fails.
- **`test-s1208-ry.mjs` (headless Chromium, 49 checks):** all pass now. On 3a7fc0d4 (run with `CHECK_SOFT=1` to see every check), 45 pass and three fail: the read-only modified time, Unopened and Loaded.
- **`real-app-date.sh` (WebKitGTK, private headless sway):** unchanged this round. Rerun on this tree, all 133 checks pass (`/tmp/grove-s1208-ry-app.luk84Z`).

**Full run after r23:** tsc and `vitest run` pass.
- **Known main failures, failing here too:** `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- **`test-friction`:** failed in the chain on one budget (`enter_list_item` 17ms against 16ms, an editor path this round doesn't touch) and passes alone.
- **`test-bases-card-links`:** failed in the chain and once alone, at a card link's open, not a cell edit.
  - An A/B, three runs each alternating: this tree failed once, and the 3a7fc0d4 tree once ("List embedded: a notice when the found note cannot be loaded").
  - So it is the intermittent failure the review lists as known, not this change.
- **Everything else passes, `test-s1208-ry.mjs` and the other Bases suites among them.** Screenshots the run rewrote were restored.

## Review r24 fixes (Codex, e38a0c26: FAIL)

**Blocker: two cells of one unopened row left at once could undo each other.**
- **Fixed in `bases/cells.ts`:** every cell's write to a note now waits its turn behind the one before for that note (`inTurn`, keyed by the note's path), across cells and across the Base's views. Each turn reads the note (or its open document) only once the write before it has landed.
  - So the checkbox's change reads the note with the date already in it, and writes both. Typing is untouched: a date still commits on leaving, and only the read, change and write wait.
  - Each cell's own queue and the tracking from r23 stay as they were. The close waits for both commits.
- **Test, Chromium (RY bases, Pair).** Pair is a row whose note isn't open, `due: 2026-12-02`, `done: false`. The first read of the note after arming is captured and then held.
  - 15 is typed in the day and the field stays focused for 400ms. Then a real click on the row's checkbox: leaving the date starts its write, whose read is held.
  - **While held:** one read of the note so far (the checkbox's waits its turn).
  - **The close:** started through the stand-in window (r23), and the read released 300ms in.
  - **At destroy:** `---\ndue: 2026-12-15\ndone: true\n---\nPair\n`, both values and the body as it was. Then the table shows 2026-12-15 and the box checked.
  - **On e38a0c26:** two reads while held, and at destroy `due: 2026-12-15` with `done: false`: the date's late write undid the checkbox. That is the reviewer's interleaving.
- **Seen while testing:** leaving a cell's field has the table rebuild its rows from the files (BV's focusout catch-up). While the checkbox's write waits behind a held read, that rebuild draws the box with the file's value, unchecked, until the write lands and the next rebuild shows it checked.
  - It isn't new. A date cell whose write hasn't landed is drawn the same way, on e38a0c26 too.
  - Nothing is lost, and with an ordinary read of a few milliseconds it wasn't seen. It's listed under Known gaps.

**Nit: the close's warning for a pending cell save.**
- **Tracked work now has a kind** (`editGate.ts`): `rename` is the default, used by a rename's link updates, its tabs and bookmarks, and another window's move. A Bases cell's write is tracked as `save`.
- **The close's dialog** (`stillRunning()` in `main.ts`) keeps "closing now can leave links, tabs or bookmarks with the old name" for renames. A pending cell save says "Grove is still saving “due” in Note.md; closing now can lose those changes."
- A vault switch's refusal names the work as before ("while Grove is still updating …").
- **Unit (`saveLoss.test.ts`):** `pendingWork` by kind, and both sentences in main.ts.
  - The first form of this change put the sentences inside `confirmCloseUnsaved`, past the 600 characters an existing check of that function allows before its `confirmDialog`. It failed that check, and the sentences moved to the helper.

**Tests, before and after (the new Chromium suite copied onto an e38a0c26 tree):**
- **`test-s1208-ry.mjs` (headless Chromium, 50 checks):** all pass now. On e38a0c26, Pair fails, as above, and every r23 check passes (run with `CHECK_SOFT=1`; the en-GB block after it doesn't run once a check has failed).
- **`vitest run`:** 141 files, 2293 tests pass, the new kind test among them.
- **`real-app-date.sh`:** unchanged this round. Rerun on this tree, all 133 checks pass (`/tmp/grove-s1208-ry-app.4Io1cs`). The Bases changes have no native case: the real-app script drives note properties.

**Full run after r24:** tsc passes, and so do `vitest run` and 118 of the 123 test and posttest commands, `test-s1208-ry.mjs`, `test-friction` and every Bases suite among them.
- The five that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- Screenshots the run rewrote were restored.

## Review r25 fixes (Codex, ac64ff1f: FAIL)

**Blocker: a delayed second cell could copy another vault's note during a switch's rollback, and a rename could lose or misplace a waiting cell write.**
- **Cause:** r24's turns assumed a write that resolved was on disk for the next turn's read. A write sealed by a switch, or held by a rename, resolves as queued without touching disk. The next turn then read with no vault, from whichever vault the backend served.
- **Fixed in `bases/cells.ts`:**
  - **Bound to the accepting vault.** A cell's write is bound, from the moment it is accepted, to the page's vault then (`cellTarget`). Its turn is keyed by that vault and the note's path.
  - **Edits the latest text.** A turn for a note that isn't open edits the text that vault's queue still holds for the note (`authoritativeNote`: queued, or a recovery write still out), and reads the note only when there is none. So a turn behind a queued write edits that write's text, whether the queue holds it for a switch's seal or a rename's hold.
  - **Read bound to the vault.** The read names that vault (`readNote(path, vault)`, which the backend refuses for a vault it doesn't serve), and the write is submitted for it (`writeVaultNote`'s source). A refused read isn't dropped: the turn waits until the backend serves that vault again (a switch rolled back) and reads then.
  - **The switch can't go on meanwhile.** The write is tracked work, which the switch counts as unsaved (`stillDirty`). A peer with it refuses, so the switch rolls back rather than going on, and the wait isn't on a barrier that needs this work.
  - **Follows a rename.** A write still waiting follows a rename of its note. `vaultWrite.ts` gains `onHandoffRetarget`, called from `retargetHandoff`, which a rename runs in the same turn as it releases its hold. The waiting writes' paths, and their turns, move with the queue, so a later turn writes the moved note and doesn't make the old path again.
  - Typing is untouched: none of this runs before a cell's value is committed.
- **Tests, `bases/cells.test.ts` (new, unit, 4 tests).** The queue, seal, holds, retarget and replay are the real ones. The backend is a stand-in with vaults A and B, each with its own Pair.md body: it refuses a read for the vault it doesn't serve, and writes go to the vault it serves.
  - **Switch and rollback.**
    - The date's read is held after taking A's text, and the checkbox is accepted while A is current.
    - Writes sealed and the backend moved to B, then the read released: both writes queued for A. The checkbox's turn edited the date's queued text: one read in all, for A, and nothing written.
    - Rolled back (backend A, unsealed) and the queue replayed: A's Pair.md has `due: 2026-12-15`, `done: true` and A's body. B's is untouched.
  - **A read that starts after the backend moved** (before the page heard): refused for A, nothing read from or written to B. When the backend serves A again, it reads A and writes there.
  - **Pair under a rename, twice:** the date's read released while the path is held, and after the move.
    - The rename does as fileOps does: hold, move on disk, retarget, release, flush.
    - Both times Moved.md has both edits and the body, and Pair.md isn't made again.
  - **Mutants (scratch copies of the tree):**
    - The read put back as before (no vault, no queued text): the switch test, the moved-backend test and the rename-while-held test fail.
    - The retarget hook disabled: the rename-after-the-move test fails.
- **Chromium (RY bases):** unchanged, all four Bases checks pass with the new writer, Pair included.
- **Not covered:**
  - **Peers:** the switch's peer protocol itself isn't driven in the test. The seal, backend move, rollback and replay are, in the order the review gives.
  - **Other windows:** one window's turns don't order another window's writes, as the review notes.
  - **A stalled read or write** stalls later cell writes to that note. The close's deadline then asks.

**Nit: the close warning's test checked spelling.**
- **`stillRunning()` moved to `quitFlush.ts`,** exported. main.ts's dialog calls it.
- **`saveLoss.test.ts`** now builds the message with save-only, rename-only and mixed work, and checks it exactly. A source check confirms the dialog puts `stillRunning()` first in its message.
- **`saveBoundary.test.ts`'s rename test** checked main.ts's source for the old-name sentence. It now checks `stillRunning()` while the rename's work runs, and that the dialog uses it.

**Full run after r25:** tsc passes, and so do `vitest run` (the new `bases/cells.test.ts` among it) and 118 of the 123 test and posttest commands, `test-s1208-ry.mjs` (50 checks) and every Bases suite among them.
- The five that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- `test-bases-card-links` stopped after 107 checks in the chain, and once alone (`scrollIntoView` found no link yet, the load flake noted before). The next run alone passed all 112. On e38a0c26 it stopped at the same 107. It draws cards, lists and boards and writes no cell.
- **`real-app-date.sh`:** unchanged this round. Rerun on this tree, all 133 checks pass (`/tmp/grove-s1208-ry-app.suXPgh`). The Bases changes have no native case.
- Screenshots the run rewrote were restored.

## Review r26 fixes (Codex, 4d268980: FAIL)

**Blocker: a peer could overwrite a later cell edit with an obsolete queued text, or replace another window's newer body.**
- **Cause:** r25's reader took any queued text as the note's newest.
  - A direct write advances the path's generation, but the older queued record stays in memory until a flush, which skips it by generation. The reader didn't skip it.
  - In a peer unsealed without a flush, the checkbox written over the queued date left the date-only record in place. The next cell started from it again and undid the checkbox.
  - The cells' writes also carried no base. The first direct write replaced whatever the note held: another window's save after the rollback, say.
- **Fixed:**
  - **`vaultWrite.ts`: `pendingNote(vault, path)`.** Gives the queued record, or a replay still out, only while its generation would still replay (the flush's own rule, `pathGen(path) > gen` skips it). It comes with the guards that record's write carries: its `base`, or a restore's `expected` and `approved`. Once a later write has passed it, a writer reads the note instead.
  - **`vaultWrite.ts`: `writeVaultNoteOver(path, text, base, …)`.** A write over the text it was made from.
    - It is submitted as `writeVaultNote` submits, or queued with that base when it can't be (sealed, moved backend, held path).
    - When the note no longer holds the base (`note-changed-since-read`), the changes are merged onto what it holds and written over that, up to 5 tries. That is the step a queued save's replay already takes (`writeOverBase`), now one shared `mergeOnto`. A real conflict keeps the other text as a conflict copy, as replay does.
  - **`bases/cells.ts`:**
    - A cell's write to a note that isn't open starts from `pendingNote`, else from the note read from its vault, which becomes its base.
    - It is written with the guards it started from: `writeVaultNoteOver` with the base, or the restore's condition. So a queued cell change keeps the original base through every later change, and replacing a guarded record no longer drops the guard.
    - A note opened during the read is edited in its editor, not from the text read.
- **Tests (`bases/cells.test.ts`, real queue, seal and replay; the stand-in backend now refuses a write over a base the note no longer holds, with the note's text, as both backends do):**
  - **New, the review's case:**
    - The date is queued while the peer is sealed. The peer is unsealed with no flush, and another window saves a new body.
    - Then two direct cell changes: the checkbox, then a new date.
    - After each, and after the flush, the whole note is checked: both new values on the other window's body, the passed date record not replayed, no conflict copy, B untouched.
  - **The four r25 tests pass unchanged:** they now go through the base checks too.
  - With the r26 code, all 7 tests in the file pass, and 142 across it and the save suites (`saveLoss`, `saveBoundary`, `saveBarrier`, `replayBase`, `saveMerge`).
  - **Mutants (scratch copies):**
    - `pendingNote` ignoring generations: the new test fails.
    - Cells writing with no base: the new test fails.

**Should-fix: a refused read in a peer could wait forever.**
- **Cause:** r25 waited only for this page's backend root to change back. A peer's never changes: only the starter moves its root to B and back, and THAW only unseals. A refusal arriving after the rollback missed even that.
- **Fixed in `bases/cells.ts` (`noteStart`):**
  - A read refused for another vault is tried again after a pause: 100ms, doubling to 2s.
  - It is woken at once by a root change of this page.
  - No event alone is waited for, so a missed or absent one can't strand it, and a peer that still has A as its root doesn't spin.
- **Tests, the peer's root is never changed in either:**
  - **The loop:** the read is refused while B is served. Over 650ms there are 2 or 3 reads, and the work stays tracked. Then A is served and the peer is unsealed: written in A, B untouched, tracking done.
  - **A late refusal and a following cell:**
    - The read is refused while B is served, but the reply arrives only after A is served again. A second cell is accepted meanwhile. Then the peer is unsealed.
    - Both values land in A, and B is untouched. The reads are exactly the refused one, its retry, and the second cell's read of the note the first wrote.
    - The work is tracked until both are written.
  - **Tracking is the real path:** the tests go through `commitCell`, now the single place a cell's commit is tracked (`trackWork`) and written. `cellEditor` calls it.
  - **Mutant:** with the timer removed (root change only), both new tests fail; the late-refusal one, run alone, never finishes (timed out at 5s).

**Not covered:**
- **Peers:** the switch's peer messages aren't driven. The peer's side is played in the order the review gives (seal, backend to B, refusal, backend back, unseal), with this page's root never changing.
- **A record with neither base nor expected,** an older build's, or one queued from elsewhere without a base, is still written over as it was.
- **A passed record isn't retired until the next flush acknowledges it.** If the window restarts first, its replay is a merge over its base onto the newer note: harmless unless the newer note changed the same lines, which then leaves a conflict copy.

**Full run after r26:** tsc passes, and so do `vitest run` and 118 of the 123 test and posttest commands, `test-s1208-ry.mjs` (50 checks, Pair among them), `test-bases-card-links` and every Bases suite among them.
- The five that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- **`real-app-date.sh`:** unchanged this round. Rerun on this tree, all 133 checks pass (`/tmp/grove-s1208-ry-app.gRJ2F8`). The Bases changes have no native case.
- Screenshots the run rewrote were restored.

## Review r27 fixes (Codex, 28699ae7: FAIL)

**Blocker: a failed direct cell write discarded the earlier queued edit.**
- **Cause:** r26 advanced the note's generation before sending, as `writeVaultNote` does. Started from a queued date (generation 1), the checkbox's write took generation 2 before the backend had it.
  - If that write failed (an I/O error, a conflict copy that couldn't be made, a refused restore condition), nothing was queued in its place.
  - The date was then passed: no writer started from it, and the next flush acknowledged it without sending it. The date, already reported saved, was lost.
- **Fixed in `vaultWrite.ts`: `writeNoteFrom(path, text, start, …)`,** replacing r26's `writeVaultNoteOver`. It writes a text made from `start`, which is pendingNote's record (now carried as `from`) or the note as read, as that record's successor.
  - **Can't be submitted now** (sealed, moved backend, held path): queued in the record's place under a new generation, with the record's guards. That is the only case that advances the generation, as a queued write always has.
  - **Sent:** with the record's guards, either a restore's condition or over its base, merged and sent again on `note-changed-since-read` (up to 5 tries). The generation isn't advanced. So a failure leaves the record exactly as it was, still the text to start from and still replayed by the flush. A record another writer queued meanwhile stays newer, and still replays.
  - **Landed:** only then is the record it was made from retired (`retireNote`), dropped from the queue and its durable record. A flush that has already taken it out for replay is left to finish: a merge over its base onto the newer note. Either way it is marked passed, and nothing starts from it again.
- **`bases/cells.ts`:** a cell's write to a note that isn't open goes through `writeNoteFrom` with what it started from.

**Should-fix: opening the note installed the obsolete queued text.**
- **Cause:** the editor's load prefers `authoritativeNote` (a queued or in-flight recovery write) over the disk. It still held the date-only record after the checkbox written from it had landed.
- **Fixed:**
  - A landed successor now retires the record (above).
  - `authoritativeNote` and `pendingNote` both skip a record marked passed, including one still out for replay.
  - Genuinely outstanding recovery writes are unchanged: a record is passed only by a landed write made from it.

**Tests (`bases/cells.test.ts`, real queue, seal, replay and, for the last, a real `NoteEditors`):**
- The stand-in backend gives each file a version, refuses a restore whose file changed (`note-changed-on-disk`), and refuses a write over a base the note no longer holds.
- **A failed write:**
  - Setup: the date is queued under seal, the peer is unsealed with no flush, and another window saves a new body.
  - The checkbox's write fails once with an I/O error, then the disk works again. The cell reports the error.
  - The date is still the queued text to start from, with its base. The flush writes it, merged onto the new body. Nothing else is in A.
- **A refused restore:**
  - Setup: a restore is queued under seal, conditional on the file's version, and another window then changes the file.
  - The cell's write made from the restore is refused. The changed file is left as it is.
  - The restore is still queued with its condition. The flush is refused too, changing nothing, and the restore stays queued.
- **The note opened after a landed write:**
  - Setup: date queued, unsealed, new body, checkbox written.
  - The editor opens Pair before any flush. The whole document is the note as written: both values on the new body.
  - Then the table unchecks the box through that editor. The editor's save writes it: the date, unchecked, the new body. The flush leaves it so.
- **The r26 and earlier tests pass unchanged.** All 10 in the file, and 170 across it and the save, recovery and read-order suites (`saveLoss`, `saveBoundary`, `saveBarrier`, `replayBase`, `saveMerge`, `readOrdering`, `restoreGuard`).
- **Mutants (scratch copies):**
  - The generation advanced before sending, as in r26: the failed-write and refused-restore tests fail.
  - No retirement on landing: the editor test and r26's two-edit test fail.
  - The retry timer removed (r26's should-fix): both peer tests fail.

**Not covered:**
- **Chromium:** the switch and rollback aren't driven there. The editor-open case is a unit test with a real `NoteEditors`, not a click in the app. The Chromium Bases checks (real clicks and typing, Pair's held read) pass unchanged.
- **A failed write's own value isn't kept:** the checkbox the user set is reported as not saved, as any refused cell write is.

**Full run after r27:** tsc passes, and so do `vitest run` and 118 of the 123 test and posttest commands, `test-s1208-ry.mjs` (50 checks, Pair among them), `test-bases-card-links` and every Bases suite among them.
- The five that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- **`real-app-date.sh`:** unchanged this round. Rerun on this tree, all 133 checks pass (`/tmp/grove-s1208-ry-app.tUi2Wq`). The Bases changes have no native case.
- Screenshots the run rewrote were restored.

## Review r28 fixes (Codex, ba16a2db: FAIL)

All four blockers came from one design: r26 and r27 wrote a cell's successor of a queued record directly, beside the queue's own replay of that record, and kept the two consistent by hand. Now a cell's change made from a queued record goes into the queue, and the queue's replay is the only writer for it.

**What changed (`vaultWrite.ts`, `vaultRoot.ts`, `bases/cells.ts`):**
- **`writeNoteFrom` from a queued record:**
  - The cell's text takes the record's place in the queue, with the record's guards (its base, or a restore's condition), then a flush sends it.
  - Its landing is acknowledged and retired as any replay's is. That includes the storage-verified retirement, owed and retried when storage refuses, and the record's legacy rows and move markers.
  - A record stored under another key (another page's, or a legacy one) is named by the new one (`movedFrom`), so the new one's landing retires it too, as a load's newer record does.
- **Checked against the queue in the same turn:**
  - `writeNoteFrom` commits only if what the cell started from is still the note's state then: the same queued record, or none, with no replay of the note out.
  - Otherwise it returns "stale", and the cell sets its value again on what is there now: re-read, or the newer record. A write over a read the note no longer holds (`note-changed-since-read`) is "stale" too. The cell's own merge and conflict copy are gone; setting the value again needs neither.
  - Up to 5 tries, then the cell reports the note kept changing.
- **A replay already out is waited for (`noteReplaying`):** the cell then starts from what it left, landed or back in the queue. The wait ends only after the replay has left the flight count, so the cell's own flush can send its successor at once.
- **Generations:** a record's successor takes a generation above the record's own (`bumpPathGenAbove`), since a record loaded from another page's clock can be higher. It is checked to be the queued record before the cell reports "queued".
- **A direct write (no queued record) never touches the queue:** a record another writer queues meanwhile is left as it is, whether the write lands or fails.
- **The editor:** once a cell's write lands (directly, or by the queue's replay), the window's editors reload the note (`NoteEditors.reload`).
  - An editor that loaded meanwhile takes the note as written, typing kept (its merge).
  - A load still reading has its load epoch moved on, so it reads again.
- **r27's `retireNote` and `passed` set are gone:** nothing is retired outside the replay's accounting now. `authoritativeNote` is as it was before r27.

**Blocker 1, a flush undoing the successor:**
- Date queued as the 15th, set back to the 2nd. The change takes the 15th's place, so no replay can send the 15th after it.
- If a replay of the 15th is already out, the change waits for it.
  - Landed: the 2nd is written over the 15th.
  - Failed late: the 15th is back in the queue, and the change takes its place.
- **Tests:**
  - A held replay that lands, and one that fails late.
  - The change first, its write held, a flush meanwhile, then a late failure and another flush.
  - The 2nd ends on disk each time, and the 15th is never sent after the change.

**Blocker 2, retirement storage refuses:**
- The change's landing is retired by the replay's verified accounting.
- **Test:**
  - Storage refuses every change as the 2nd lands. The note is still pending (`handoffPending`) and its record stays in storage.
  - Storage works again, and the next flush retires it. An unrelated save, queued under a seal, has a replay that fails.
  - After a reload (a new page reading the stored queue), nothing of Pair replays, the unrelated save does, and Pair keeps the 2nd.

**Blocker 3, a successor below a recovered generation:**
- The generation comes from `bumpPathGenAbove`, and the queued record is checked.
- **Test:**
  - A date record from a clock at 20 is held by a page whose clock restarted at zero. Its startup replay fails.
  - The checkbox while sealed is queued above it, with both values.
  - The flush writes both on A's body.

**Blocker 4, a retry replacing a newer record:**
- The queue's record is checked in the same turn the change commits. A direct write refused because the note changed sets the value again on the newest state.
- **Tests:**
  - A direct write held while another window changes the body and a newer snapshot is queued under a seal. The change is made on that snapshot, its body edit and base kept, and the flush writes it.
  - A direct write that lands, and one that fails, with a newer record queued meanwhile: that record is left exactly as it was.

**Should-fix 5, an editor opened during the write:**
- **Tests, with a real `NoteEditors`, both orders:**
  - The editor loads while the change's replay is out (it installs the text being written).
  - The editor's read is taken before the change lands and handed over after.
  - Each time the editor ends with the whole note as written. Unchecking through it is then saved to disk.

**Earlier tests:**
- r27's failed-write and refused-restore tests now expect the change to be queued in the record's place: both values kept, or the restore's condition kept and never forced over the changed file.
- Every r24 to r27 test passes unchanged otherwise. 20 tests in `bases/cells.test.ts`.

**Mutants (scratch copies):**
  - The wait for a replay out removed: both held-replay tests fail.
  - The successor's generation not raised above the record's: the higher-clock test fails.
  - A refused direct write thrown instead of set again: the newer-snapshot test fails.
  - No editor reload once the change lands: both editor tests fail.
  - Storage-refusal retirement has no mutant: it is the replay's own accounting, unchanged here, and the test checks its effects (pending, the stored record, the reload).

**Not covered:**
- **Chromium:** the switch, rollback and replay races are unit tests, with the real queue, seal, holds, replay, storage accounting and editor. The Chromium Bases checks (real clicks and typing, Pair's held read) pass unchanged. The editor is a real `NoteEditors` without a view.
- **A failed queued change:** the cell reports success once its change is queued: the queue keeps it and retries. A restore whose condition fails keeps the change queued behind it until the restore is resolved.
- **Moves during a write:**
  - A move or delete while a change's replay waits on its own conflict copy (the queue's `writeOverBase`) is the queue's existing behaviour: unchanged here.
  - The cell path no longer awaits a conflict copy of its own. Each try starts again from the target's path, which follows a move.
  - A delete between a cell's read and its direct write: the backend creates the note again from the based write (`vault.rs`). Not changed.
- **Other windows:** a turn's order and the wait for a replay are per window.

**Full run after r28:** tsc passes, and so do `vitest run` and 117 of the 123 test and posttest commands, `test-s1208-ry.mjs` (50 checks, Pair among them) and every Bases suite among them.
- Five of the six that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- `test-drawing` failed in the chain once ("Offset embed ln fits", a layout wait after 12 checks). Alone it passed all 21, twice on this tree and once on ba16a2db. It is load, and it doesn't touch the note queue.
- **`real-app-date.sh`:** unchanged this round. Rerun on this tree, all 133 checks pass (`/tmp/grove-s1208-ry-app.05SkzK`). The Bases changes have no native case.
- Screenshots the run rewrote were restored.

## Review r29 fixes (Codex, 6644d9a0: FAIL)

**What changed (`vaultWrite.ts`, `bases/cells.ts`, `noteEditors.ts`):**
- **A replaced record's bytes carried forward (`prior`):** a cell's change that takes a queued record's place under the same storage key now carries that record's exact stored text (and any it carried itself). The change's landing retires those bytes too, through the same verified accounting (`settleOrOwe`, `retireLanded`): removed only if storage still holds exactly them, owed and retried while storage refuses. A newer, unrelated payload under the key isn't touched.
- **A same-property race reported, not overwritten:** a cell's write remembers the property (type and value) its first try started from. A retry that finds the property changed to another value meanwhile (another window's save between the read and the based write) throws "“due” in Pair.md was changed elsewhere meanwhile: yours wasn't saved over it" and writes nothing; the other value stays. A change to another property, or to the body, is still taken and the cell's value set again on it. If the property already holds the cell's value, nothing is written.
- **The open editor takes the written text (`NoteEditors.wrote`):** once a cell's write lands (directly, or by the queue's replay, whose merged text is now passed to its listener), an editor of the note in this window takes the text as written, with no read: typing kept by the same merge a reload uses (`takeOutside`, now shared with `reload`). A load still reading has its epoch moved on, so it reads again; a reload still reading gives way. With the editor's own save out, it reloads instead, which waits for that save. The cell's next write to the note waits for this (`reconciling`), so it never edits the editor's older text.
- **A replay out follows a move and stops on a delete (`flights`):** each note replay out is registered with its path. `retargetHandoff` moves it with the queue's records; `discardHandoff` marks it dropped. The replay over a base (`replayOverBase`, as `writeOverBase`) checks after each merge, the conflict copy awaited: dropped, it retires its record and writes nothing; its path held or the vault sealed, it goes back in the queue with its merged text and base, at its path as it is now; otherwise it writes that path. A failed replay is queued again at its current path, or not at all once dropped.
- **A cell's write whose note was deleted (`onHandoffDiscard`):** a cell target under a deleted path is marked; after its read, the cell throws "Pair.md was deleted: “done” wasn't saved" before any write, so the based write can't create the note again.

**Blocker 1, the 15th replaying after a restart:**
- **Test (the refusal moved before the change):** the 15th queued and stored; storage then refuses every change, and the cell sets the date back to the 2nd. The 2nd is on disk, nothing is queued, the 15th's record is still stored and the note is pending (`handoffPending`) for its retirement. Storage works again; an unrelated save is queued under a seal and its replay fails; the next flush retires the 15th. A new page reading the stored queue has nothing of Pair and the unrelated save, which then lands; Pair keeps the 2nd.
- r28's test (the refusal after the change lands) still passes.

**Blocker 2, a retry overwriting a same-property edit:**
- **Tests:** a date (the 2nd read, the 15th requested, another window saves the 20th before the based write) and a list (`[a]` read, `[a, c]` requested, another window saves `[a, b]`). Each time the cell reports the conflict, the other version stays on disk and nothing is queued.
- **Beside them:** another window checks the box between the date's read and write: the date is set again on it, both kept. r28's disjoint body test and newer-snapshot test pass unchanged.
- A queued change's replay is the queue's: where both changed the same lines it keeps the cell's lines and the other version as a conflicted copy (unchanged; the brief's "preserve the conflicting version").

**Should-fix 1, an obsolete open editor:**
- **Unit tests, real `NoteEditors`:** no queued date; the checkbox's direct write held; the note opens (unchecked), with and without typing in it; the write lands and an uncheck is started at once. The editor reads nothing, ends unchecked with the typing kept, and its save writes that.
- **Chromium (real clicks):** a click on Box's checkbox in a Base table (note not open, nothing queued), its write held in the page's api; the note opens beside the table; the write is released and a second click unchecks the box, every read of Box held from the landing until 300ms after the click. After r29: the uncheck is saved, in the editor and on disk, with no read of the note (51 checks pass). On 6644d9a0 with the same script: the editor's reload read was held, the uncheck changed nothing, and the editor, disk and table ended checked (assertion failed). Without the read hold the check passed on 6644d9a0 too (its reload read finished before the second click), so the hold is what reproduces it.
- The earlier editor tests (the editor loading while a queued change's replay is out, and its read handed over after the landing) pass.
- A failed reload read no longer matters here: the editor isn't reloaded after a cell's write unless its own save is out.

**Should-fix 2, a replay recreating a moved or deleted note:**
- **Tests, the conflict copy held (`setConflictCopier`):** the 15th queued; another window sets the 20th on the same line; the flush's replay merges and waits on the copy. Then, as fileOps does it (hold, rename or delete on disk, retarget or discard, release):
  - moved, the copy released after the rename: the merged text is written to Moved.md;
  - moved, the copy released before the rename (the path held): the replay goes back in the queue merged, follows the move, and the next flush writes Moved.md;
  - deleted: nothing is written.
  - Each time Pair.md stays absent, the other version is the conflicted copy, and nothing is pending.
- **A direct read handed over after a delete:** the cell reports the delete, nothing is written, Pair.md stays absent.

**Mutants (scratch copies, each against the cells tests):**
- `prior` not passed to the landing's retirement: the storage-refusal-first test fails.
- The same-property comparison removed: both race tests fail.
- `NoteEditors.wrote` not called on landing: both new editor tests and both r28 editor tests fail.
- A replay out not moved by `retargetHandoff`: the after-rename test fails.

**On 6644d9a0:** with this round's `cells.test.ts`, the 9 new tests fail and the 21 earlier ones pass.

**Not reproduced in the real app:** `real-app-date.sh` has no Bases cases, and the release build has no hook to hold a write, a read or a conflict copy, or to refuse storage; another window's save would need a second window and timing within a few milliseconds. The cases were driven in headless Chromium (should-fix 1, real clicks) and in unit tests with the real queue, holds, storage accounting and editor. The real-app run below is the existing 133 checks.

**Full run after r29:** tsc passes, and so do `vitest run` and 117 of the 123 test and posttest commands, `test-s1208-ry.mjs` (51 checks, Box's among them) and every Bases suite among them.
- Five of the six that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- `test-canvas-cards` failed in the chain ("Six on-screen link cards load a frame"). Alone it passed all 48, twice, on this tree. It doesn't touch the note queue. On a plain extract of 6644d9a0 outside the worktree it failed alone twice after 35 checks; that wasn't looked into further.
- **`real-app-date.sh`:** rerun on this tree, all 133 checks pass (`/tmp/grove-s1208-ry-app.B0uC84`).
- Screenshots the run rewrote were restored.


## Review r30 fixes (Codex, 670f982c: FAIL)

**What changed (`vaultWrite.ts`, `bases/cells.ts`):**
- **A dropped replay's record retired with verified accounting (`dropRecord`):** a delete reaching a note replay that is out (waiting on its conflict copy, say) now retires the replay's stored record at once, as a landing does: its own bytes, the bytes it replaced under the same key (`prior`), a legacy blob's row. If storage refuses, the retirement is owed: the note stays pending, and each flush and commit tries again. When the replay ends, the same retirement runs again (it does nothing once settled): after its merge (the `dropped` result), and now also when it fails. A conflict copy that fails used to skip the retirement, and the replay was never queued again but its record stayed stored.
- **A moved replay's record follows the move:** `retargetHandoff` rewrites a replay out's stored record in place with the new path. That's done only while the key holds exactly this job's text; the key stays live while it flies. A restart before it settles replays the moved note, never the old name.
- **Replays found at their path now (`flights`):** the in-flight registry replaces r28's `replaying` map and the `sending` map, which were keyed by the path a replay was taken at.
  - `noteReplaying` waits for every replay out at the path now, one moved there included.
  - `writeNoteFrom` counts one there as stale.
  - The flush sends no other record for that path until each has settled.
  - `authoritativeNote` (an editor's load) gives the text being sent only to the note it is sent to.
- **The landing path heard (`notify(text, path)`):** a replay's listener hears the path it wrote, and a direct write's hears its own. The cell's `landed` reconciles the editor at that path, not the target's path when the write was accepted.

**Blocker, a failed conflict copy resurrecting a deleted note:**
- **Tests, each pairing:** the conflict copy kept or failing × storage working, or refusing the removal at first.
  - The 15th is queued and replaying over another window's 20th, its conflict copy held. The note is then deleted as fileOps does it (hold, delete on disk, discard, release).
  - **With storage working:** the record is gone as the delete is made, before the copy is released, so a restart then has nothing to replay.
  - **With storage refusing:** the record is still stored and the note is pending once the replay ends. When storage works again, the next flush retires it.
  - After each, nothing of Pair is stored or pending. A new page reading the stored queue has nothing of Pair, and its flush writes nothing: Pair.md stays absent.
- r29's delete case (the copy kept) passes unchanged.

**Should-fix 1, a moved replay undoing a later cell edit:**
- **Test:**
  - The 15th's replay waits on its conflict copy; Pair.md is renamed to Moved.md.
  - The table then sets Moved.md's date to the 21st. That cell write waits: 50ms later nothing more has been written.
  - The copy is released. The replay writes the 15th to Moved.md, with the 20th as the copy, and then the cell's write sets the 21st on it. Moved.md ends with the 21st, and Pair.md stays absent.
- **Test (the move and a restart):** after the rename, while the copy still waits, storage holds the record only under Moved.md, with the 15th. Once the replay lands, that record is gone too.

**Should-fix 2, the moved note's text in the wrong editor:**
- **Test, with a real `NoteEditors`:**
  - The 15th's cell write is made from a workspace with that editor set. Its replay waits on the copy, and Pair.md is renamed to Moved.md.
  - Moved.md opens with the text being written to it.
  - A new Pair.md (another date and body) is made and opened: it shows its own text. Before this round its load got the moved note's text being sent (the `sending` map was keyed by the old path), so the test found this too.
  - The copy is released: Moved.md's editor holds the 15th, and Pair.md's still holds its own text.
  - The table then checks Moved.md's box. The change is made in its editor and saved: Moved.md ends with the 15th and checked, and Pair.md keeps its text on disk and in its editor.

**Mutants (scratch copies, each against the cells tests):**
- A failing replay's catch not retiring a dropped record: both failing-copy delete tests fail.
- The delete not retiring a replay out's record: both delete tests with storage working fail (the record still stored before the copy is released).
- `noteReplaying` finding only replays taken at that path: the later-edit test fails.
- The cell's `landed` using the target's path instead of the landing path: the two-editor test fails.
- The move not rewriting a replay out's stored record: the move-and-restart test fails.

**On 670f982c:** with this round's `cells.test.ts`, the 7 new tests fail and the 30 earlier ones pass.

**Not reproduced in the browser or the real app:** each case needs a replay held on its conflict copy while a rename or delete is made, and some also need storage refusing, or a restart in between. Neither the browser mock nor the release build has a way to hold a conflict copy or to refuse storage. A user can't time a rename inside that window either: the copy is one backend write. These were driven in unit tests with the real queue, holds, storage accounting and editor, using the same hold, rename-or-delete, retarget-or-discard and release steps fileOps takes. The Chromium and real-app runs below are the existing checks.

**Full run after r30:** tsc passes, and so do `vitest run` (Bases' 37 cell tests among them) and 118 of the 123 test and posttest commands, `test-s1208-ry.mjs` (51 checks) and every Bases suite among them.
- The five that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`. `test-canvas-cards` passed in the chain this time.
- **`real-app-date.sh`:** rerun on this tree, all 133 checks pass (`/tmp/grove-s1208-ry-app.cdbx4t`).
- Screenshots the run rewrote were restored.

## Review r31 fixes (Codex, 9308321b: FAIL)

**What changed (`vaultWrite.ts`, `bases/cells.ts`):**
- **A note's own storage key, never another job's (`noteStoreKey`):** a note this page queues is stored under the key its queued record already has. Otherwise it gets the key derived from its path, or the next numbered one (`…\0~1`, as `moveRecord` numbers them) while another job owns that key.
  - Another job means a queued note at another path, or a replay out that is now at another path.
  - A replay moved away keeps the key it was taken under while it is out: that key is the one `fly` keeps live, and r30 rewrites its record there with the new path.
  - A note queued meanwhile under the old name used to derive that same key, and its commit wrote over the moved note's only record.
  - `rememberNote` and `writeNoteFrom` both use the same function, so a record's guards and `prior` bytes are worked out against the key it is really stored under.
  - No transfer between keys is needed: the replacement never takes the moved replay's key, so each job's record stays where its owner verified it. A replay that fails is queued again at the moved path, under its own key, apart from the replacement's.
- **A cell change waits for a replay out at its note, open or not (`settledAt`):** before each try, `setCell` now waits until no replay is out at the target's path (one moved there included) and this window's editor has taken what the last one left. Then it reads the target again (its path, `deleted`, whether its editor is open) in the same turn as the change to an open editor. Before, only a note that isn't open waited (in `noteStart`). A loaded editor took the change at once, and its save could land ahead of the replay, which then wrote its older text over it.

**Blocker, the moved note's record overwritten:**
- **Tests, two:**
  - The 15th is queued and replaying over another window's 20th, its conflict copy held. Pair.md is renamed to Moved.md as fileOps does it.
  - A new Pair.md (the 30th, its own body) is made, and the table sets its date to the 31st while writes are sealed, so the change is queued.
  - Then either the copy stays held, or it fails and the replay is queued again at Moved.md, and the queue is committed (`preserveAccepted`).
  - In both, storage holds one record for each note under different keys: Moved.md's with the 15th, Pair.md's with the 31st.
  - **The restart:** a new page (a fresh module instance) reads the stored queue while the old page's copy is still held, and finds both notes queued. Its flush writes the 15th to Moved.md, keeping the 20th as a copy, and the 31st to Pair.md.
- **On 9308321b:** with the copy held, the moved note's record was gone, because the replacement's record overwrote it. With the copy failing, the replacement's record was gone instead: both were stored under one key, and the moved note's was written last.

**Should-fix, an open destination's cell save overtaking the moved replay:**
- **Test, with a real `NoteEditors`:**
  - Only the first conflict copy is held: the replay's. A later one (an editor's own merge) is kept at once.
  - Pair.md is renamed to Moved.md, and Moved.md is opened: its editor starts from the 15th being sent.
  - The table sets the 21st, and the editor is flushed. 50ms later, Moved.md on disk still has the 20th: neither the cell change nor the save got ahead.
  - The copy is released. The replay writes the 15th, the editor takes it, and then the cell's change sets the 21st in the editor, which saves it.
  - The editor and Moved.md both end on the 21st, the copy holds the 20th, and Pair.md stays absent.
- **On 9308321b:** Moved.md already had the 21st while the replay still waited, so the editor's save had gone ahead of it.

**Mutants (scratch copies, each against the cells tests):**
- `rememberNote` taking the key derived from the path again: both blocker tests fail.
- `setCell` waiting only for the editor's reconciling, not for a replay out: the open-destination test fails.
- r30's five mutants, run again, each still fails its r30 test. Two now also fail a new one: `noteReplaying` finding only replays taken at that path fails the open-destination test, and the move not rewriting a replay's stored record fails the held-copy blocker test.

**On 9308321b:** with this round's `cells.test.ts`, the 3 new tests fail and the 37 earlier ones pass.

**Not reproduced in the browser or the real app:** both cases need a replay held on its conflict copy while a rename is made. The blocker also needs a seal and a restart while the copy is still held; the should-fix needs the destination open and a second conflict copy let through. As in r30, neither the browser mock nor the release build can hold a conflict copy, and a user can't time a rename inside that window: the copy is one backend write. Nothing was driven by hand in either for these. They were driven in unit tests with the real queue, holds, storage accounting and editor, using the same hold, rename, retarget and release steps fileOps takes, and a fresh module instance as the restarted page. The Chromium and real-app runs below are the existing checks.

**Full run after r31:** tsc passes, and so do `vitest run` (Bases' 40 cell tests among them) and 118 of the 123 test and posttest commands, `test-s1208-ry.mjs` (51 checks) and every Bases suite among them.
- The five that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- **`real-app-date.sh`:** rerun on this tree, all 133 checks pass (`/tmp/grove-s1208-ry-app.gvQhqP`).
- Screenshots the run rewrote were restored.

## Review r32 fixes (Codex, 45832a0b: FAIL)

**What changed (`vaultWrite.ts`, `noteEditors.ts`):**
- **A moved replay's record rewrite tracked until confirmed (`storeFlightPath`, `Flight.unstored`):** when `retargetHandoff` moves a replay that is out, it rewrites the replay's stored record in place to name the new path (r30).
  - The rewrite is made only while the key holds exactly this job's text, and is read back.
  - Before, a refusal was ignored: the record kept naming the old path, and nothing tried again.
  - Now a refused or unconfirmed rewrite marks the flight. Each durable commit (`persistOwn`, so `preserveAccepted` and every queued write's commit) tries it again, under the same ownership check, and reports failure while it is unresolved.
  - The mark goes when the rewrite is confirmed, or with the flight once it lands, is queued again, or is dropped by a delete. A replay queued again is committed at once, with its record written from the queue at the moved path. That already happened after a merge; now it happens after a failed send too, which before waited for the next commit.
  - A key holding another payload is that payload's: left alone, still unresolved. A key holding nothing has no record of this job's to replay (retired, or never stored): nothing is written there.
- **An editor's own save waits for a replay out at its note (`NoteEditors.write`):** before an ordinary save, the editor waits for every replay of the queue out at the note's path, one moved there from another path included (`noteReplaying`). Then it checks everything again: the note's path (a move meanwhile), its editor (a close or delete), the seal and holds, the generation, and whether it is still dirty.
  - This covers typing in Properties (a date field's commit is a property transaction in the editor), and the body. r31 only ordered the table's cell changes.
  - **No cycle:** the replay waits for nothing of the editor's. Its landing only starts the editor's reconciling (`wrote`), which with a save out reloads after that save, as before.

**Blocker, a refused rewrite losing the moved edit:**
- **Test:**
  - The 15th is replaying over another window's 20th, its conflict copy held. Storage then refuses every change while Pair.md is renamed to Moved.md.
  - The record still names Pair.md, and a commit (`preserveAccepted`) returns false, leaving it as it was.
  - Storage works again. A new Pair.md is made and its date set to the 31st from the table while writes are sealed. That queued write's commit retries the rewrite.
  - A commit then returns true. Storage holds Moved.md's record with the 15th and Pair.md's with the 31st.
  - **The restart:** a new page reads the stored queue, the copy still held. Its flush writes the 15th to Moved.md (the 20th kept as a copy) and the 31st to Pair.md.
- **On 45832a0b:** the commit during the refusal returned true.

**Should-fix, a date typed in Properties rolled back by the moved replay:**
- **Test, with a real `NoteEditors`:**
  - Only the first conflict copy, the replay's, is held. Pair.md is renamed to Moved.md, and Moved.md is opened with the 15th being sent.
  - The 21st is set as the note's date field commits it: a `input.property` transaction in its editor. The editor is flushed.
  - 50ms later Moved.md still has the 20th, and no copy of the editor's was made.
  - The copy is released. The replay writes the 15th, and the editor's save then writes the 21st.
  - The editor and Moved.md end on the 21st. The only conflict copy is the replay's (the 20th), and Pair.md stays absent.
- **On 45832a0b:** Moved.md already had the 21st while the replay still waited.

**Mutants (scratch copies, each against the cells tests):**
- `persistOwn` not retrying an unconfirmed flight rewrite: the refused-rewrite test fails.
- The editor's save not waiting for a replay out: the Properties test fails.
- r31's two and r30's five mutants were run again, as listed under "Review r31 fixes".

**On 45832a0b:** with this round's `cells.test.ts`, the 2 new tests fail and the 40 earlier ones pass.

**Not reproduced in the browser or the real app:** both cases need a replay held on its conflict copy while a rename is made. The blocker also needs storage refusing for that moment, then a restart while the copy is still held. As in r30 and r31, neither the browser mock nor the release build can hold a conflict copy or refuse storage, and a user can't time a rename or a typed date inside that window: the copy is one backend write. Nothing was driven by hand in either for these. They were driven in unit tests with the real queue, holds, storage accounting and editor, using the same hold, rename, retarget and release steps fileOps takes, a property transaction as the date field makes, and a fresh module instance as the restarted page. The Chromium and real-app runs below are the existing checks, which type dates into Properties with real input.

**Full run after r32:** tsc passes, and so do `vitest run` (142 files, 2335 tests, Bases' 42 cell tests among them) and 117 of the 123 test and posttest commands, `test-s1208-ry.mjs` (51 checks) and every Bases suite among them.
- Five of the six that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- `test-bases-card-links` failed in the chain, timing out waiting for "List embedded: a notice when the found note cannot be loaded". Alone it passed all 112 checks, twice, on this tree. That check is about loading a note, which this round doesn't touch.
- The catch's commit was added after the chain. Rerun on the final tree: tsc, `vitest run`, the cell tests, the A/B, `test-s1208-ry.mjs` (51 checks) and `real-app-date.sh`, all as above.
- **`real-app-date.sh`:** all 133 checks pass (`/tmp/grove-s1208-ry-app.kpSfls`).
- Screenshots the runs rewrote were restored.

## Review r33 fixes (Codex, 37cb26d9: FAIL)

**What changed (`vaultWrite.ts`, `handoffStore.ts`):**
- **Storage that can't be had isn't a key holding nothing:** `storeFlightPath` (a moved replay's record rewrite), `retireKey` and `moveRecord` now treat `storage()` returning null as a failure. That covers the getter throwing and storage missing. A key that can't be read is a failure too, kept apart from a read that finds nothing.
  - Before, `storeFlightPath` read null as an absent key and cleared its retry mark. The first commit then failed, but the next one, after storage came back, skipped the unmarked replay and succeeded with its record still naming Pair.md.
- **One mark for a record that may name an old path (`stalePath`):** this replaces r32's `Flight.unstored`. A job joins when a move begins, for a replay out or a queued job of any kind, and leaves only when a write of its record is confirmed by reading it back.
  - A replay out: each commit rewrites it in place (`storeFlightPath`), only while its key holds its own text. A key that reads as empty has nothing of it to replay, so the mark goes.
  - A queued job on this page's own keys: each commit's put rewrites it.
  - A queued job on another page's key, or a legacy blob's note: each commit makes its move again (`restage`, `moveNoteRecord`).
  - While any job is marked, the commit (`persistOwn`, so `preserveAccepted` and each queued write's commit) returns false.
  - A queued note whose move wasn't confirmed and that a flush then sends keeps its mark as a replay. Before, nothing marked it: the move of a queued note with storage unavailable, then its replay going out, left a record of the old name that no commit fixed.
- **A write taken whose read-back throws stays the job's own (`tried`, `ownedNow`, `ourTexts`):** `ownItem` remembers the exact text it tried, `movedFrom` entries included, per job and key, until a confirmed write of that job replaces it.
  - Each check of what a job owns (a replay's rewrite, `moveRecord`, a landing's acknowledgement, a cell change taking a queued record's place, a bytes replacement superseding another) takes such a text as the job's once storage shows it holds it.
  - Each retirement (landing, a replay's drop, a bytes landing, a superseded snapshot) also retires it as one of the job's own texts (with `prior`). That works without a commit in between, and while reads still fail it is owed.
  - Unrelated payloads are left alone: only the exact texts the job wrote count.
- **A delete's retirement owed when storage fails (`discardRecord`):** a queued job's record on a delete goes whatever its key holds, as before. But storage unavailable, an unreadable key, or a refused removal now leave the retirement owed, with every text of the job's the key may hold, so the note is pending and each flush and commit tries again.
  - Before, an unreadable key counted as nothing to retire, and a refused one was ignored. This page's own keys were only cleaned by a later commit's sweep, so a restart before it replayed the deleted note at its old name. Another page's key was never cleaned.
- **A destination snapshot superseding a moved queued note:** that retirement is now owed when not settled, as above, instead of ignored.
- **A key list that stops part way (`storedKeys(disk, listed)`):** the commit's sweep can't show that nothing is left to go, so the commit fails.
- **A load whose list stops part way, or one of whose records can't be read:** nothing is loaded, and every record stays for the next load. Before, an unreadable record was skipped. If it was the one that names another as moved (a rename whose old record storage wouldn't remove), the old record loaded and replayed at the old name.
- **Reads that threw out of the commit:** `releaseLosers` read two keys outside any `try`, so a read that threw escaped `persistOwn`. Now that commit fails and the record is left as it is. `stripLegacy` read outside its `try` too, so a delete's legacy strip could throw out of `discardHandoff` and skip the rest of the delete. Now it returns false.

**The sweep: every storage call in `handoffStore.ts` and `vaultWrite.ts`, by failure.** "Conservative" means the failure is taken as not done, and something tries again: a commit, a flush, owed retirement, or the next load.
- **`storage()`** (getter throws, no storage): returns null. `writeItem`, `dropKey`, `stripLegacy`, `ackRecord`, `retireLanded`, `persistOwn`, `releaseLosers` and `settleKey` already treated null as failure. `storeFlightPath`, `retireKey`, `moveRecord` and the delete path did not, and now do. The legacy note move (`moveNoteRecord`) counts it as taken. `loadStored` loads nothing (conservative: the next load reads it). `namesAll` reads it as "not named" (conservative).
- **`getItem` throws:** `moveRecord` (both keys), `storeFlightPath`, `discardRecord`, `releaseLosers`, `stripLegacy` and `ownedNow` now handle it. The rest already caught it: `retireKey`, `ackRecord` and `retireLanded` return false. `sourceThere` and `moveDone` count it as not done, under `moveDone`'s `try`. `loadStored` now loads nothing when any record's read throws, as above. `namesAll` and `obsidianRecordKey` treat it as not there. The `.obsidian` lane's `acknowledge` leaves the record for a later write, which applies it again harmlessly.
- **`setItem` throws:** `writeItem` returns false. `ownItem` keeps the job's earlier text, and now remembers the tried one. Every caller of `ownItem` either rewrites again at the next commit or marks the job (`stalePath`, owed, `lane.unstored`).
- **The read-back after a write throws:** `writeItem` returns false, though storage may hold the new text. That text is now the job's (`tried`); see above. `stripLegacy`'s write read-back returns false, and the row is stripped again later.
- **`removeItem` throws:** `dropKey`, `stripLegacy` and `moveDone` return false. Callers owe it (landings, drops, deletes, superseded snapshots), keep the tombstone, or fail the commit (the sweep). `releaseLosers`' removal of another page's older copy is left: a later load replays the newer generation, and the older is named by it.
- **Absent key vs unreadable storage:** absent reads as `null` from an available store. Every site above that reads a key now tells that apart from storage null or a throw.
- **`storedKeys`** (`length` or `key()` throws): the commit's sweep fails the commit, and a load loads nothing. `releaseLosers` keeps what it listed, which is conservative: nothing listed is dropped.
- **Not changed:**
  - A legacy (pre-r17) blob's structural, bytes or property jobs still aren't moved to their own records on a rename (as before r33).
  - A legacy note's replay out isn't rewritten while it flies, but now the commit fails until it settles.
  - A delete's strip of a legacy blob isn't owed when refused.
  - All three need a record written by a version before S1208 RA r17.

**Blocker, storage unavailable during the rename:**
- **Tests, one per failure (the page can't have storage at all; every read throws):**
  - The 15th is replaying over another window's 20th, its conflict copy held, its record stored. Storage fails while Pair.md is renamed to Moved.md, and a commit returns false.
  - Storage comes back. The record still names Pair.md: nothing counted it settled.
  - A new Pair.md is made and its date set to the 31st while sealed. That write's commit makes the rewrite.
  - A commit then returns true, with Moved.md's record holding the 15th and Pair.md's the 31st.
  - **The restart:** a new page, the old one's copy still held, writes the 15th to Moved.md (the 20th kept as a copy) and the 31st to Pair.md.
- **On 37cb26d9:** with storage unavailable, Moved.md had no record after recovery. The rewrite was never tried again, because the replay had been taken as settled. With every read throwing, it already passed: r32 retried a read that threw.
- **Test, a queued note moved while storage is unavailable, then sent:**
  - The 15th is queued, storage goes, and Pair.md is renamed. The flush sends the 15th to Moved.md, and the write is held, never answered.
  - A commit fails. Storage comes back, and the next commit rewrites the replay's record to Moved.md.
  - A restart writes the 15th to Moved.md, and Pair.md stays absent.
  - On 37cb26d9 the record still named Pair.md after recovery.

**Should-fix, a write taken whose read-back throws:**
- **Tests, with a commit before the landing and without one:**
  - The 15th is replaying, its copy held. The move's rewrite is written and its read-back throws once. Storage holds the record naming Moved.md.
  - Then optionally a commit (it succeeds), and the copy is released. The 15th lands in Moved.md.
  - Its record is gone and nothing is pending.
  - Another window then sets the 25th, and a restart has nothing to replay: Moved.md keeps the 25th.
- **On 37cb26d9:** with a commit, the commit returned false, rejecting the moved bytes as foreign. Without one, the moved record stayed stored after landing.

**Other variants covered (`cells.test.ts`):**
- **A moved replay landing while every removal throws:** the flush fails and the note is pending, its record still stored. Once removals work, a flush retires it, and a restart leaves a later change alone. This passed on 37cb26d9 too.
- **A queued note deleted, one test per failure (storage unavailable; every read throws; every removal throws):** the note is pending and a commit fails. Once storage works, a flush retires the record, and a restart doesn't write Pair.md. All three failed on 37cb26d9, with nothing pending after the delete.
- **A restart that can't read the moved record while the one it replaced is still stored:** the rename's new record was written, and the old one's removal threw. The new page loads nothing, so Pair.md isn't written. The next start reads both, loads the moved record, and writes the 15th to Moved.md. On 37cb26d9 the first restart queued the 15th for Pair.md.
- r32's refused rewrite (`setItem` throwing) and r30's refused removal on a delete are kept.

**Mutants (scratch copies, each against the cells tests):**
- `storeFlightPath` taking storage null as an absent key: the unavailable-storage rewrite test fails.
- `ownItem` not remembering a tried text: both read-back tests fail.
- A delete's retirement not owed: the three delete tests fail.
- A queued job's move not marked: the queued-move test fails.
- A load skipping a record it can't read: the load test fails.
- r32's two, r31's two and r30's five mutants were run again. Each still fails its own tests, and r32's rewrite-retry, r31's key and r30's rewrite mutants now fail some of this round's tests too.

**On 37cb26d9:** with this round's `cells.test.ts`, the 8 new tests named above fail and the 44 others pass.

**Not reproduced in the browser or the real app:** every case needs a replay held on its conflict copy, or a queued write, while storage fails in a chosen way during a rename or delete, and then a restart. Neither the browser mock nor the release build can make the page's storage throw on demand or hold a conflict copy. A user can't time a rename inside that window either. Nothing was driven by hand for these. They were driven in unit tests with the real queue, holds and storage accounting against a storage stub whose getter, reads, removals and read-back fail on demand, using the steps fileOps takes, and a fresh module instance as the restarted page. The Chromium and real-app runs below are the existing checks.

**Full run after r33:** tsc passes, and so do `vitest run` (142 files, 2345 tests, Bases' 52 cell tests among them), the 10 Bases suites (247 tests), and 117 of the 123 test and posttest commands, `test-s1208-ry.mjs` (51 checks) and every Bases suite among them.
- Five of the six that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- `test-math-typing` failed in the chain at "the first command, `\frac`, is picked", after its 23 checks before that passed. Run alone, it passed all 64 checks, twice, on this tree. It types in math, which this round doesn't touch.
- **`real-app-date.sh`:** all 133 checks pass (`/tmp/grove-s1208-ry-app.ln7P14`).
- Screenshots the runs rewrote were restored.

## Review r34 fixes (Codex, 66a8ecc9: FAIL)

**What changed (`vaultWrite.ts`):**
- **Blocker, a failed read dropping a pending .obsidian edit:** `obsidianRecordKey` answers "unread" when the read throws. The commit's sweep then keeps the key and the commit fails.
- **Same kind, found in the sweep:** a .obsidian file's lane skipped an edit it couldn't read, so an older edit could be written later over a newer one. Now nothing is written, the failure is reported as a read failure, and the flush retries.
- **Startup:** `loadStored` reads every record once. `settleMoves` finds the markers in that snapshot and the load uses the same texts, so no second read or listing can hide a marker. Every record a marker names is skipped, removed or not.
- **A queued move's unconfirmed new record:** `moveRecord` reads the new key again (`settleAttempt`). If the record is there, the move is done. If the key still can't be read, the job keeps its old key and the attempt is owed by its exact text (`oweAttempt`): pending, commits failing, until it is retired. A foreign record there stays. A legacy note's conversion does the same.
- **A failed legacy conversion:** a flight writes `saved.path`; the legacy name is kept only for the row to retire.
- **Two more legacy cases, found in the sweep:** a delete after a failed conversion now retires the row under its old name (owed if refused). A legacy replay moved while out, then queued again, still knows its row's name.
- **`releaseLosers`:** a listing that stops part way, or an older copy that can't be removed, now fails the commit.

**Tests (`cells.test.ts`, 12 new):** one-shot read failure at classification; the .obsidian order; second read and second listing at startup; the attempted destination read back once, twice, and not removable; a foreign replacement there; the legacy note over its base, plain with a failed first send, deleted, and moved while out. On 66a8ecc9, 11 fail. The foreign-replacement test passes there too and is kept as a guard.

**Not changed:**
- When the page can't have storage at all, a lane still writes the edits this page holds, so settings save where storage is blocked. If storage comes back, an older stored edit could then be applied after a newer one.
- A property or create replay's record that can't be retired on landing isn't owed, as before.

**Mutants (scratch copies, each against the cells tests), eight new:** an unreadable .obsidian key taken as disposable; the lane skipping an unreadable edit; the markers read again instead of from the snapshot; the attempted key not read again; the attempt not owed; a flight writing the legacy name; a legacy row not retired on a delete; a moved legacy flight forgetting its row. Each fails its own tests. The 14 from r30 to r33 were run again and still fail theirs. The second-listing test has no mutant of its own; it fails on 66a8ecc9.

**Full run after r34:** tsc passes, and so do `vitest run` (142 files, 2357 tests, Bases' 64 cell tests among them) and 117 of the 123 test and posttest commands, `test-s1208-ry.mjs` (51 checks) among them.
- Five of the six that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- `test-bases-card-links` timed out in the chain at "List embedded: a notice when the found note cannot be loaded", as it did in r32. Run alone, it passed all 112 checks, twice, on this tree.
- **`real-app-date.sh`:** all 133 checks pass (`/tmp/grove-s1208-ry-app.Xk9dQA`).
- The storage failures were driven in unit tests only: neither the browser nor the real app can make storage fail on demand.
- Screenshots the runs rewrote were restored.

## Review r35 fixes (Codex, cc2f24b1: FAIL)

**Blocker, a partial acknowledgment undoing a saved .obsidian setting.** With 2 then 8 stored and 8 written, a failed read or removal of the older record left it queued while the newer one's was deleted. A fresh page then wrote 2 over 8.

**What changed (`vaultWrite.ts`, `handoffStore.ts`):**
- **Order:** once written, a file's edits move to its lane's `applied` list. `retireApplied` removes their records oldest first and stops at the first it can't confirm gone, so the newest edit's record outlives every older one. Later flushes and commits carry on from there.
- **No second write from this page:** an applied edit is never sent again, so a later change by another program isn't overwritten while its record waits. A new edit of the file is still written.
- **Closing:** an applied edit held only in memory, behind an older record that won't go, makes a close unsafe until it is stored. Commits store it. The file counts as pending until its records are gone.
- **A record stored but not read back** is matched by its text and removed too.
- **Storage refused after the page had it** (`storageLost`): older edits may be stored out of sight, so the lane waits and reports a read failure. This closes the r34 gap for such a page.

**Tests (`cells.test.ts`, 8 new):** a one-shot acknowledgment read failure and a refused first removal, separately, each recovered by this page and by a fresh one. Each asserts 8 on disk right after the write and after the flush, with no records left. The others: a newer edit held only in memory, another program's later change, a record stored but not read back, and storage lost after an older edit was stored. On cc2f24b1, 7 fail. The "not read back" test passes there too and is kept as a guard.

**Not changed:**
- A page that has never had storage since it started still writes the edits it holds, so settings save where storage is blocked. An older edit stored by an earlier page could then be applied later.
- If the page is gone before the older records are retired, the next page replays the remaining edits in order and ends on the newest. A change another program made to that same setting in between is overwritten.
- A property or create replay's record that can't be retired on landing isn't owed, as before.

**Mutants (scratch copies, each against the cells tests), six new:** the retirement going on past a failed read; past a refused removal; a memory-only applied edit counted as safe; applied edits sent again; a record not read back left behind; lost storage read as empty. Each fails its own tests. 22 from earlier rounds were run again and still fail theirs.

**Full run after r35:** tsc passes, and so do `vitest run` (142 files, 2365 tests, Bases' 72 cell tests among them) and 118 of the 123 test and posttest commands, `test-s1208-ry.mjs` (51 checks) among them.
- The five that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- **`real-app-date.sh`:** all 133 checks pass (`/tmp/grove-s1208-ry-app.9cpG23`).
- The storage failures were driven in unit tests only: neither the browser nor the real app can make storage fail on demand.
- Screenshots the runs rewrote were restored.

## Review r36 fixes (Codex, de20b6d6: FAIL)

**Blocker, storage refused for one access.** `storage()` gave null when the `localStorage` getter threw, then `storageLost()` asked the getter again. If that second access worked, the older edit was dropped from the lane with its record still stored, and the newer one's record was deleted. A restart, or this page's next flush, then wrote the older value over the newer.

**What changed (`handoffStore.ts`, `vaultWrite.ts`):**
- `storage(got)` reports from its own access whether storage was refused after the page had it (`got.lost`). `storageLost()` is gone, so nothing asks a second time.
- `retireApplied` stops when that access was refused. Every record stays, and the next flush or commit goes on from the oldest.
- The merge scan (`obsidianRecords`) uses the same answer: nothing is written, a read failure is reported, and the flush retries.
- The other callers of `storage()` were checked. None asks again after a refusal.

**Tests (`cells.test.ts`, 3 new):** the getter stub can now throw for one access (`denied`).
- Refused as the older record is retired, recovered by this page and by a fresh one: 8 is on disk, both records stay, and recovery clears both without changing the setting.
- Refused at the merge, with the older edit stored and the newer only in memory: nothing is written, then both are, in order.
- All 3 fail on de20b6d6.

**Not changed:** the gaps listed under "Review r35 fixes".

**Mutants (scratch copies, each against the cells tests), one new:** the retirement going on after a refused access. It fails its two tests. The merge scan's r35 mutant, moved to the new code, now fails the new merge test too. All 29 fail their tests.

**Full run after r36:** tsc passes, and so do `vitest run` (142 files, 2368 tests, Bases' 75 cell tests among them) and 117 of the 123 test and posttest commands, `test-s1208-ry.mjs` (51 checks) among them.
- Five of the six that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`.
- **`test-bases-card-links` is flaky, on this branch's base too.** It fails where it returns to the dashboard's tab and clicks the "vanish" link: the link isn't there yet, or the notice never shows. Run alone, alternating, it failed 2 of 10 times on `c6fd9f4` and 4 of 10 here, in the same two ways. Too few runs to tell the rates apart. Earlier rounds called this load in the chain; it also happens alone. The test wasn't changed.
- **`real-app-date.sh`:** all 133 checks pass (`/tmp/grove-s1208-ry-app.oCAuWw`).
- The storage failures were driven in unit tests only: neither the browser nor the real app can make storage fail on demand.
- Screenshots the runs rewrote were restored.

## Review r37 fixes (Codex, 1cbf7c62: FAIL)

**Should-fix, storage giving nothing for one access.** `typeof localStorage` runs the getter. When it gave `undefined`, `storage()` returned before checking whether the page had storage before, so the older edit was dropped from the lane as in r36. A successful check also ran the getter a second time. The review found no sign that WebKitGTK or Chromium does this.

**What changed (`handoffStore.ts`, `vaultWrite.ts`):**
- `storage()` reads `globalThis.localStorage` once. A throw, `undefined` and `null` all count as lost storage (`got.lost`) if the page had it before. The retirement and the merge scan needed no change.
- A page that never had storage still keeps its edits in memory and writes them.
- `resetHandoffForTests` also forgets that the page had storage (`forgetStorageForTests`), since each test is a page of its own. Tests that run without storage after ones that had it need this.

**Tests (`cells.test.ts`, 5 new, 80 in all):** the getter stub can give `undefined` instead of throwing (`nothing`).
- The r36 retirement tests (recovered by this page, by a fresh one) and merge test now run both ways. The 3 `undefined` cases fail on 1cbf7c62.
- A page that never had storage, its getter throwing or giving nothing: the edit is written and nothing is left waiting. These are guards. The throwing one fails on 1cbf7c62 too, but only because the reset there doesn't forget storage.

**Not changed:** the gaps listed under "Review r35 fixes".

**Mutants (scratch copies, each against the cells tests), two new:** `undefined` returned before the check, and storage counted as lost on a page that never had it. Each fails its own tests. The 29 from earlier rounds still fail theirs.

**Full run after r37:** tsc passes, and so do `vitest run` (142 files, 2373 tests) and 118 of the 123 test and posttest commands, `test-s1208-ry.mjs` (51 checks) among them.
- The five that fail are the ones that fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-web-embeds` and `test-math`. `test-bases-card-links`, flaky as noted under r36, passed.
- The first `vitest run` had one failure: `bases/edge.test.ts` sorted 10,000 rows in 68 ms against its 50 ms ceiling. This round doesn't touch that code. It then passed alone three times and in a second whole run, which is the one counted above.
- **`real-app-date.sh`:** all 133 checks pass (`/tmp/grove-s1208-ry-app.UDEvxQ`).
- The storage failures were driven in unit tests only: neither the browser nor the real app can make storage fail on demand.
- Screenshots the runs rewrote were restored.

## Merge of main b0678776 into RY (after the r38 review: PASS)

**Conflicts:** `package.json`, `main.ts` and `vaultWrite.ts`. In the first two, both sides are kept: main's whole test list plus `test-s1208-ry.mjs`, and the combined imports. `properties.ts`, `noteEditors.ts`, `properties.css` and `vaultRoot.ts` merged by themselves and were checked by diff.

**`vaultWrite.ts`, where RY's replays meet main's SK and SI rules:**
- Two pages' records of a note are ordered by their bases (main's `ancestry`), under RY's store keys. A change made from the queued record itself (`writeNoteFrom`) is that record's successor (`follows`). Without this it could be taken for an independent edit, and be refused or leave a conflicted copy.
- A record is passed over as already superseded only if it is this page's own: boards and drawings by `landedHolds`, notes by the path's generation.
- An unbased board's replay (`replayUnbasedBoard`) checks after its read whether it was moved, deleted or held, as a note's replay does.
- `mergeOnto` also handles boards, and serves both the direct write and the replay.
- Records kept as copies, and structural creates, retire through RY's `ownedNow`, `ourTexts` and `settleOrOwe`.

**Tests (`replayBase.test.ts`, 4 new):** a change made from another window's queued record, to other text and back to its base text; an unbased board moved or deleted while its replay reads it. Three mutants (no `follows`, no path check, no dropped check) each fail their own tests. The earlier rounds' mutants were not rerun on the merged source.

**Full run on the merged tree:** tsc passes, `vitest run` passes (152 files, 2528 tests), `test-s1208-ry.mjs` passes (51 checks), and `real-app-date.sh` passes (133 checks, `/tmp/grove-s1208-ry-app.jTux31`).
- Of the test and posttest commands, four fail, all already known to fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math`.
- A first real-app run was void: the binary was built without the `devUrl` for port 1427, so the app showed only "Could not connect". The run counted above used a rebuilt binary.
- Screenshots the runs rewrote were restored.

## Merge of main 36f4cb21 into RY (S1208 TB and TC)

**Conflicts:** `package.json` and `editor/properties.ts`. `package.json` is main's list plus `test-s1208-ry.mjs`. `properties.ts` keeps both sides: RY's `leaveDate`, typed dates and kept date row, and TC's `commitPropertyDraft`, focus rule (`left`), undo on a row and names compared without case. `noteEditors.ts` and `saveBoundary.test.ts` merged by themselves and were checked by diff; the two imports from `editor/properties` are now one.

**Where the two met:** when a field is left for nowhere, TC's `dispatch` gives the focus back a moment later, because its redraw removed the field. RY keeps a date field's row through its own write, so there it took the focus back into a date just left, perhaps with the pane showing another note by then (`leaveDate`). `dispatch` no longer does that while the date field being written is still on the page.
- **New check in `test-s1208-ry.mjs`:** a date left for nowhere is written and stays left. Without the guard it fails (the focus is back in the field).

**Full run on the merged tree:** tsc passes, `test-s1208-ry.mjs` passes (52 checks), `real-app-date.sh` passes (133 checks, `/tmp/grove-s1208-ry-app.P8zSkH`, binary rebuilt for main's `search.rs`), and main's `test-s1208-tb.mjs` and `test-s1208-tc.mjs` pass.
- **`vitest run`:** 155 files, 2561 tests. The first run had one failure: `bases/edge.test.ts` sorted 10,000 rows in 50.2 ms against its 50 ms ceiling (also seen under r37; this merge doesn't touch that code). The second whole run, in the chain, passed.
- Of the 152 test and posttest commands, four fail, all already known to fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math`.
- The earlier rounds' mutants were not rerun on the merged source.
- Screenshots the runs rewrote were restored.

## Review int1 fixes (Codex, e9578448: FAIL)

**Blocker, a passed record left in the queue.** When a later write had passed a queued note, the flush skipped it but ignored whether its record could be removed. If storage refused, the flush still reported success and the record stayed. A restart can't tell it was passed, and wrote it over the newer save.

**What changed (`vaultWrite.ts`):** a skipped record retires through `dropRecord`, as a deleted note's does: verified, owed while storage refuses, and counted as failed until settled.

**Should-fix, Bases names compared with case.** A `due` column editing a note with `Due` added a second property, which left the note's properties uneditable.

**What changed (`bases/`):**
- `propOf` (`model.ts`) finds a note's property for a column: the exact spelling first, then `sameName`. `cells.ts` uses it for the first lookup, the retries and the refresh after a list add. The note's spelling is kept.
- The table, cards, Kanban and copied results looked properties up by exact spelling too, and now use `propOf`, so what is shown is what is edited.
- When no note spells the name as the column does, the table takes the cell's type from the row's own property. Otherwise a `Due` date in a `due` column opened as a text field.

**Tests:**
- `cells.test.ts` (4 new): a passed record flushed while storage refuses changes, or throws on reads. It stays pending, is retired once storage works, is never sent, and a fresh module load leaves the newer date. Also a `due` cell on a note with `Due`, and `Due` added by another window between the read and the write: the conflict is reported and theirs is kept.
- `test-s1208-ry.mjs` (1 new): 15 typed in a Base's `ryday` cell for a note with `Ryday`.
- Four mutants (removal unverified, exact lookup in `cells.ts`, exact lookup in the table, no type fallback) each fail these tests. The earlier rounds' mutants were not rerun.

**Full run:** tsc passes, and so do `vitest run` (155 files, 2565 tests), `test-s1208-ry.mjs` (53 checks) and `real-app-date.sh` (133 checks, `/tmp/grove-s1208-ry-app.eCBk9R`).
- Of the 152 test and posttest commands, five fail. Four are known to fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math`.
- The fifth, `test-canvas-cards`, failed once at "Six on-screen link cards load a frame", the load-timing flake in the SQ, SN and SY notes. Alone, it passed 5 of 5 here and 5 of 5 on e9578448.
- The storage failures were driven in unit tests only. No test covers the `propOf` change in cards, Kanban or copied results with a mixed-case name.
- Screenshots the runs rewrote were restored.

## Review int2 fix and merge of main cf9a999f (S1208 SX) (Codex, 15169462: FAIL)

**Merge (`32dd18ea`):** one conflict, the test list in `package.json`: main's list, with `test-s1208-sx.mjs`, plus `test-s1208-ry.mjs`.

**Blocker, a dotted property written to another one.** int1's `propOf` takes a column's ID and strips its `note.`. `cells.ts` gave it a name already stripped, so the column `note.note.due` (the property `note.due`) wrote to `due`, or added a second `note.due` when there was no `due`.

**What changed (`bases/model.ts`, `bases/cells.ts`):** `propNamed` finds a property by its literal name (exact spelling first, then `sameName`). A cell's write, its retries and the list refresh use it. `propOf` is `propNamed` on a column's ID, stripped once, and only display uses it.

**Tests:**
- `test-s1208-ry.mjs` (5 new, table to file): 15 typed in a `note.note.rydot` cell of notes with `note.rydot` and `rydot`, with `note.rydot` only, and both again as `Note.Rydot`. Also two items added in a row to `note.rylist` beside `rylist`, the second onto the list drawn again after the first.
- `cells.test.ts` (2 new): the same four notes through `writeCell`.
- Two mutants (the name stripped again in the write, and in the refresh) each fail. The refresh one fails only in the browser script. The earlier rounds' mutants were not rerun.

**Full run on the merged tree:** tsc, `test-s1208-ry.mjs` (58 checks), `audit:offline` and `real-app-date.sh` (133 checks, `/tmp/grove-s1208-ry-app.jkndL9`) pass.
- **`vitest run`:** 155 files, 2581 tests. The first run had one failure: `drawing/scene.test.ts` parsed 5,000 elements in 25.35 ms against its 25 ms ceiling, in code this round doesn't touch. The second whole run, in the chain, passed.
- Of the 153 test and posttest commands, four fail, all already known to fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math`.
- **A first real-app run was void** (15 checks failed, `/tmp/grove-s1208-ry-app.JMFCH8`). From `Zoomoutminute` to the end, the pointer helper received exactly every other command, by its log against a good run's, so clicks never reached the app. That fits a second process reading the script's FIFO; which one is unknown. The run counted above used the same source and script.
- The review's nit stands: no check times how soon a menu opens on hover.
- Screenshots the runs rewrote were restored.

## Review int3 fix (Codex, 95c6f822: FAIL)

**Blocker, a failed Bases cell save dropped by a close.** A date typed into a cell of a note that isn't open has no editor and no queue record. When the note's read or its direct write failed, `commitCell` ended its tracked work, so the close's next check found nothing unsaved. The window went with the old date on disk and no question.

**What changed:**
- **`editGate.ts`, `bases/cells.ts`:** the failed edit is kept as a failed save until it is saved, replaced by a newer edit of that cell, or its note is deleted. It follows a move.
- **`quitFlush.ts`, `main.ts`:** a close tries it again first. If that fails, the close is not clean and claims nothing as preserved: it asks and names the cell, and with no one to ask the window stays.
- **A retry** writes only while the property still has the value the edit was made over (as read, or as the cell showed it if no read succeeded). If it changed since, theirs is kept, and the close still tells the edit as unsaved.
- **`vaultSwitch.ts` (beyond the review):** a switch reloads the page and would drop the same edit. It tries again too, and refuses, naming the cell, while the save fails.

**Tests:**
- `test-s1208-ry.mjs` (5 new, with the app's own close arguments and default preservation): a rejected read and a rejected direct write. Each asks and stays, stays with no one to ask, then the next close saves the 15th without asking. Also "Close without saving" lets the window go.
- `cells.test.ts` (6 new) and `saveBarrier.test.ts` (1 new, the vault switch).
- On 95c6f822's source the browser script fails at the first new check: destroyed, not asked, still the 2nd on disk. It stops there, so the later new checks were not seen failing on that source.
- Four mutants (preservation allowed, the close's checks ignoring failed saves, no retry on close, no baseline from the shown value) each fail. The first three fail only in the browser script. The earlier rounds' mutants were not rerun.
- The switch test caught a bug in this fix before it was committed: a retry that ended at once was put back on the failed list.

**Limits:**
- A failed edit is held in page memory only. A crash loses it, and only a close or a vault switch tries it again, or typing the value again.
- While one is held, a close doesn't try the durable keep for other unsaved work either; it asks.
- An edit refused because the property changed elsewhere doesn't hold a vault switch: it was reported, and trying again can't save it.

**Full run:** tsc, `vitest run` (155 files, 2588 tests), `test-s1208-ry.mjs` (63 checks), `audit:offline` and `real-app-date.sh` (133 checks, `/tmp/grove-s1208-ry-app.SJLFHd`) pass.
- An earlier `vitest run` had two failures: the switch test above, and `shell/unlinked.test.ts` at 302 ms against its 300 ms ceiling, in code this round doesn't touch.
- Of the 153 test and posttest commands, four fail, all already known to fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math`.
- The failing read and write were driven in unit tests and Chromium only, not in the real app.
- A few `tsc` runs and one three-file `vitest` run went outside gheavy while the fix was written. None is counted here.
- The review's nit stands: the real-app script has no dotted property on a physical disk, and no check times how soon a menu opens on hover.
- Screenshots the runs rewrote were restored.

## Integration review int4 fixes (Codex, 9b947979: FAIL)

**Blocker 1, a conflict let a vault switch drop the edit.** The switch's retry of a failed cell edit found the property changed since and kept that change. The failure then no longer counted for the switch, which reloaded and lost the edit.

**What changed (`editGate.ts`, `bases/cells.ts`, `vaultSwitch.ts`, `shell/vaultSwitcher.ts`):**
- Every failed save holds a switch, a conflict too, and the refusal says why.
- The window that starts the switch asks. "Stay in this vault" keeps the edit; "Switch without saving" gives it up for that switch only, so if the switch is refused later the edit is still kept. The note's own value stays either way.
- This replaces int3's rule that a conflict doesn't hold a switch.

**Blocker 2, a peer reloading with a focused date outside the barrier.** A window that isn't active keeps its field focused, and a date is written only on leaving it, which happened in `beforeunload`, after the last preservation.

**What changed (`vaultSwitch.ts`, `shell/vaultSwitcher.ts`, `main.ts`):**
- Each window leaves a focused date before it flushes, and a peer waits up to 1.5 s for that write. If the save fails, the peer refuses, and the starter's notice names the cell.
- The edit gate shuts, leaving the focused field, for each window's last check: a peer at CONFIRM, the starter once the new vault is open. A date left then refuses the switch and is saved in the old vault. Typing during a slow open still works (S1208 SP). A peer's gate opens again after 10 s if neither RELOAD nor THAW comes.
- Right before its reload each window checks again for cell work or failed saves. If there is any, the page stays; a peer says so in a notice.
- A peer sends its queue when a switch is called off. A write queued while it was sealed was sent by nothing, so it stayed off disk and that window refused every later switch. The browser script found this in the first version of the fix.

**Tests:**
- `cells.test.ts` (6): the two int3 conflict tests now go through `commitVaultSwitch` (no one to ask, stay, given up but the open refused, given up). Four are new: a focused date in a peer with its read failing, then working; a date typed in a peer, and in the starter, while the new vault opens; a write started after the last acknowledgement.
- `test-s1208-ry.mjs` (5 new), with real typing and the app's own barrier and dialog. The other window's side is sent as its messages, and the reload is a stand-in.
- On 9b947979's source all 6 and all 5 fail (the script run with `CHECK_SOFT=1`, so past its first failure).
- Seven mutants each fail: retryable failures only, no date left before the flush, no gate at CONFIRM, none in the starter, no last check in the peer, none in the starter, no flush on THAW (this one only in the browser script). The earlier rounds' mutants were not rerun.

**Limits:**
- A failed edit is still in page memory only, so a crash loses it.
- A peer can't give a failed edit up from the starter's window: it is set again in its own window, or that window is closed, which asks.
- A page kept at the reload shows the old vault while the backend serves the new one, and can't save. Its notice says to copy what is needed and close it.
- No run switched vaults with two real windows. The real-app script doesn't cover a switch.

**Full run:** tsc, `vitest run` (155 files, 2592 tests), `test-s1208-ry.mjs` (68 checks), `audit:offline` and `real-app-date.sh` (133 checks, `/tmp/grove-s1208-ry-app.z86n4D`) pass.
- Of the 153 test and posttest commands, five failed. Four are known to fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math`.
- The fifth was the chain's `vitest run`: `editor/config.test.ts`, "Enter with several carets" (carets 2,000 lines apart), in code this round doesn't touch. The same tree passed whole before and after it, and that file alone 10 of 10. It looks like the parser's time limit under load, but that wasn't confirmed.
- A misquoted scratch script once ran `npx vitest` in the home folder, outside gheavy. npx refreshed its cached vitest from the npm registry (`~/.npm/_npx/69c381f8ad94b576`, left as is). Nothing in this tree uses it.
- The review's nit stands: no menu hover timing check, and no dotted property in the real-app script.
- Screenshots the runs rewrote were restored.

## Integration review int5 fix (Codex, fc703f17: FAIL)

**Blocker, a focused cell overwrote a change made before its first read.** The cell showed Dec 2, 15 was typed and kept focused, and Dec 20 was saved elsewhere before the first read. `setCell` took the 20th as the value the edit was made over, and wrote the 15th over it.

**What changed (`bases/cells.ts`):**
- The first try too compares the property with what the cell showed, once the cell's earlier writes have ended. Another value there is a conflict: the edit is kept as a failed save, holds the switch and is named. The value asked for already being there still succeeds.
- A cell can still show a value from before this window's own writes (queued, or not drawn again yet). Each window remembers what its cells left and the values those writes replaced, so that isn't taken for a conflict. It follows a move and ends with a deletion.
- On a conflict the table reads the note again. The first browser run found it still showing the 2nd, so typing the 15th again only conflicted again.
- That redraw clears the table's own message line, so the conflict is told in the app's notice.

**Tests:**
- `cells.test.ts` (3 new): the review's case through the real switch (refused, named, no open or reload, the 20th kept; set again over the 20th, the switch goes); an edit over a change made before its first read; a cell showing a value from before this window's own writes.
- `test-s1208-ry.mjs` (3 new), with real typing: the review's case; 16 then 17 in one cell with no conflict; 18 saved from a cell gone back to at once, the 17th put back elsewhere, 19 refused.
- On fc703f17's source the 3 unit tests and the review's case in the browser fail (the 20th overwritten). The "16 then 17" check passes there, as it should: it guards against false conflicts. The last check was added later and not run on that source.
- Four mutants each fail: no comparison with what was shown, no memory of own writes, the cell not learning what its write left (only in the last browser check, added for it), no reread on a conflict. The earlier rounds' mutants were not rerun.

**Limits:**
- A failed edit is still in page memory only, so a crash loses it.
- The memory of own writes is per window: another window's write is a change made elsewhere.
- The other window is simulated by its messages. No run switched vaults with two real windows.

**Full run:** tsc, `vitest run` (155 files, 2595 tests), `test-s1208-ry.mjs` (71 checks), `audit:offline` and `real-app-date.sh` (133 checks, `/tmp/grove-s1208-ry-app.G2zN61`) pass. The chain and the real app ran before the last browser check was added; the app's source is the same.
- Of the 153 test and posttest commands, six failed. Four are known to fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math`.
- `test-property-links`: its page didn't load, so no check ran. Rerun alone it passed 3 of 3 (55 checks each).
- The chain's `vitest run`: `editor/config.test.ts`, "Enter with several carets", as in int4. That file passed 5 of 5 alone and failed that test in 3 of 5 runs under deliberate CPU load, so it depends on load. This round doesn't touch that code.
- The review's nit stands: no two-window desktop test, no menu hover timing check, no dotted property in the real-app script.
- Screenshots the runs rewrote were restored.

## Integration review int6 fix (Codex, 4fa32c0e: FAIL)

**Blocker, a past local write still masked an external save.** int5 remembered which values this window's cells had written, not when. This window wrote 2 to 20; elsewhere the 2nd was put back, and a fresh row showed it; 15 was typed over that and the 20th saved elsewhere again. The old write excused the difference, and the 15th was written over the 20th.

**What changed (`shell/propertyIndex.ts`, `bases/view.ts`, `bases/model.ts`, `bases/cells.ts`):**
- The window counts its cell writes as they land. Each table row carries the count its note's properties were read at, and keeps it when a cell is drawn again from that row.
- This window's write excuses a cell showing an older value only if it landed after that row was read, or is still queued. Anything else is a conflict.
- Beyond the review: a value found already there is no longer remembered as this window's own write. Another writer may have saved it, and a second stale cell could then have written over it.

**Tests:**
- `cells.test.ts` (3 new): the review's sequence through the real switch (refused, named, no open or reload, the 20th kept); the same with the local write queued first, and a row read before it landed still accepted; the value found already there.
- The queued and stale-row cases are kept. They now say when their row was read.
- `test-s1208-ry.mjs` (1 new): the review's sequence with real typing in the real table, then 15 set over the 20th and saved. The table is told of the outside change by the script, as the test browser has no file watcher.
- On 4fa32c0e's source all 3 unit tests and the browser check fail (the 20th overwritten). That source's cell takes the shown value in another form, so one test helper was adapted for that run.
- Ten mutants were run and nine fail: order ignored, queued writes never settled, queued writes excused for good, rows read at count 0 (only in the browser), a found value taken as own, no own writes, no comparison with what was shown, the cell not learning what it wrote (only in the browser), no reread on a conflict.
- The tenth passes every test: the count taken when a cell is drawn, not when its row was read. It can only refuse an edit needlessly (a cell scrolled back into view before the table has read the note again), never overwrite. No test covers it.

**Limits:**
- An outside change that lands while a row is being read, at the same moment as this window's own write, can't be put in order.
- A failed edit is still in page memory only, so a crash loses it.
- The other window is simulated by its messages. No run switched vaults with two real windows.

**Full run:** tsc, `vitest run` (155 files, 2598 tests), `test-s1208-ry.mjs` (72 checks), `audit:offline` and `real-app-date.sh` (133 checks, `/tmp/grove-s1208-ry-app.5tMumg`) pass.
- Of the 153 test and posttest commands, four fail, all known to fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math`.
- The review's nit stands: no two-window desktop test and no menu timing check in the real-app script.
- Screenshots the runs rewrote were restored.

## Integration review int7 fix (Codex, 4ba9dea7: FAIL)

**Blocker, Escape undid a saved date.** 18 was typed over the 17th in a Base's date cell, and the field left and gone back to before the table was drawn again. Escape put back the value the cell was drawn with, the 17th, and moved the focus to the table cell. Leaving a date field writes it, so the 17th was written over the 18th.

**What changed (`editor/dateTyping.ts`, `editor/properties.ts`, `bases/cells.ts`):**
- A date field can be cancelled: it shows the value last entered, and what was half typed is dropped, so leaving it writes nothing. A cell's Escape does this before it moves the focus.
- Beyond the review: Escape in a number cell also goes back to the number last entered, not the one the cell was drawn with. No test covers it.
- Text cells are as they were. By reading, they don't write on this path: a text field compares with the text it was made with.

**Tests:**
- `test-s1208-ry.mjs` (3 new), with real typing and a real Escape: at once after going back, once the 18th is saved, and after 19 typed over it. Each checks one write, the 18th shown and on disk, and no failed save.
- `dateTyping.test.ts` (2 new, one per engine's typing): cancelled with nothing typed, a day, one digit, a month that doesn't fit, half a date, and a part cleared. Then the next edit is written as usual.
- On 4ba9dea7's source all 3 browser checks fail, the 17th written second. The unit tests call the new cancel, so they don't apply there.
- Five mutants each fail: Escape not using the cancel (only in the browser), a wrong part kept, a draft kept, the value not put back, the entered value not remembered.

**Limits:**
- Escape in a date cell was checked in Chromium only. The real-app script presses Escape for the calendar, not to cancel an edit.
- Escape doesn't cancel a date in a note's own Properties block; it never did.
- The earlier rounds' limits stand: failed edits in page memory only, and no switch with two real windows.

**Full run:** tsc, `vitest run` (155 files, 2600 tests), `test-s1208-ry.mjs` (75 checks), `audit:offline` and `real-app-date.sh` (133 checks, `/tmp/grove-s1208-ry-app.bOz22T`) pass.
- Of the 153 test and posttest commands, six failed. Four are known to fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math`.
- The chain's `vitest run`: `editor/config.test.ts`, "Enter with several carets", which int5 showed depends on load. Two full runs after it pass.
- `test-bases-card-links`: a card to scroll to wasn't on the page, a script known to be flaky. Rerun alone it passed 3 of 3 (112 checks each).
- The review's nit stands: no menu timing check and no two-window desktop test.
- Screenshots the runs rewrote were restored.

## Integration review int8 fix (Codex, ac3ce360: FAIL)

**Should-fix, a retry could recreate a deleted note.** A failed cell edit tried again (by a close or a vault switch) isn't among the waiting writes a deletion marks. With the note deleted while the retry's read was out, the deletion only forgot the failure. The read's old text was then written with the edit, making the note again; a read that failed instead put the failure back.

**What changed (`bases/cells.ts`):** a deletion marks the failed edits' targets deleted before it forgets them. The retry stops once its read is back, and its failure isn't kept.

**Tests (`cells.test.ts`, 3 new):**
- The retry is started and held, the note deleted and discarded, then the call ends: the read's old text, the read failing, or the write failing (beyond the review).
- Each checks that nothing more is written or queued, the note stays gone and no failure is kept. Then a new note at the name takes a cell's edit as usual.
- On ac3ce360's source all 3 fail: the note made again, and the failure kept again. A mutant that keeps a deleted note's failure fails all 3 too.

**Limits:**
- The deletion during a retry was driven in unit tests only, with a stand-in backend, not in the browser or the real app.
- The earlier rounds' limits stand: failed edits in page memory only, and no switch with two real windows.

**Full run:** tsc, `vitest run` (155 files, 2603 tests), `test-s1208-ry.mjs` (75 checks), `audit:offline` and `real-app-date.sh` (133 checks, `/tmp/grove-s1208-ry-app.BOBQnD`) pass.
- Of the 153 test and posttest commands, four fail, all known to fail on main: `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math`.
- The review's nit stands: no desktop case for Escape in a cell, no menu timing check, no two-window desktop test.
- Screenshots the runs rewrote were restored.

## Integrate main 2fbca199

Merged local main into RY. Kept the RY, TE and TF browser scripts in the test chain and combined the date and close helpers with main's NO_VAULT import.

- Through gheavy, tsc --noEmit and npm run audit:offline passed (288 source files).
- Vitest first passed 2,642 of 2,643 tests. Only “finds the cell under the caret” in editor/tables.test.ts failed. With four workers all 2,643 passed across 156 files. A focused Bases, saveBoundary and tables run passed all 694 tests across 25 files.
- Browser checks remain unverified. The sandbox denied listen on 127.0.0.1 (EPERM) before assertions in test-s1208-ry, test-close-freeze, test-bases-edit, test-bases, test-s1208-te and test-s1208-tf. Approval requests for loopback failed.
