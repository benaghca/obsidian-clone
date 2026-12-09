# S1208 RA findings: a day in the real app

Walked a working day in the real Tauri app (main's release build `grove-180a5b8`, WebKitGTK + the Rust backend) inside a private headless sway, driven with real key and pointer events. Ranked worst first. "Fixed" items have a regression test; "Logged" items belong to another round or were left on purpose (reason given).

## How it was run

- **Compositor:** `WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 sway -c /tmp/grove-s1208-ra-sway.conf` with its own `XDG_RUNTIME_DIR=/tmp/grove-s1208-ra-run`. The app, `grim` and the input driver only ever saw `WAYLAND_DISPLAY=/tmp/grove-s1208-ra-run/wayland-1` (an absolute path), `GDK_BACKEND=wayland`, `DISPLAY` unset, private `XDG_CONFIG_HOME`/`XDG_DATA_HOME`/`XDG_CACHE_HOME` under `/tmp/grove-s1208-ra-home`, inside `dbus-run-session`. Output 1600×1000 at 60 Hz.
- **Input:** `wtype` turned out unusable for this. It uploads a fresh ad-hoc keymap per call, so `event.code` does not match `event.key` (its `z` reports `Digit1`), and the first key after each upload is dropped. `scripts/ra-day/vinput.py` (stdlib Python, Wayland wire protocol) makes one virtual pointer and one virtual keyboard with a real US xkb keymap, then takes `type …`, `key ctrl+p`, `click x y [right]`, `dbl`, `drag`, `scroll` lines from a FIFO. It refuses to run unless `WAYLAND_DISPLAY` is the private socket path.
- **Timing:** `scripts/ra-day/measure.py` captures a screen region with `grim`, runs the action, then polls the region every ~15 ms. It reports when the first changed frame appeared and when the region settled. These are upper bounds, because they include the FIFO, the compositor, a 60 Hz frame and the grim poll. Calibration: one key in a 5-line note takes 54–62 ms by this method, so most of the ~50 ms below is harness overhead.
- **Vaults:**
  - `/tmp/grove-s1208-ra-vault` comes from `scripts/ra-day-vault.mjs`: 297 files and 286 notes in Inbox, Daily, People, Notes (with Meetings) and Templates, plus Attachments. Its `.obsidian/` holds app, daily-notes, templates and core-plugins settings pointing at those folders. It also has a daily-note template; 60 past daily notes; 140 meeting notes with YAML link lists; links, tags, tasks, callouts, tables, code, math and footnotes; four PNGs; a canvas; a two-view base; and a 1,853-line "Long reference" note.
  - `/tmp/grove-s1208-ra-5k` comes from `scripts/gen-vault.mjs` (5,000 notes, 13.6 MB).
- **Caveat:** the headless backend has no DRM device ("Failed to get backend DRM FD"), so WebKit could not use its DMA-BUF renderer and painted through shared memory. Paint-bound numbers on a real GPU session should be equal or better. Other rounds' builds kept the load average between 1 and 26 during the day; the load is given where it mattered.

## Measurements (real app, main 180a5b8)

| What | Result |
|---|---|
| Cold start to settled window, day vault (3 runs) | 605, 616, 804 ms (first frame 268–494 ms) |
| Cold start, 5k vault (load 19) | first frame 447–833 ms, note drawn by ~1.1–1.4 s |
| Command palette open (Ctrl+P), 3 runs | 31 ms each (2 frames) |
| Quick switcher open (Ctrl+O), day / 5k (load 26) | 31–32 ms / 32–47 ms |
| Switcher filtering | every keystroke repaints within 1–2 frames, day and 5k alike |
| Note switch (switcher Enter, 6 different notes) | first paint 49–84 ms; settled 143–166 ms. The ~100 ms tail is the content fade-in (motion), not layout work. |
| Back / forward (Ctrl+Alt+←/→) | first paint 48–66 ms, settled ~160 ms (same fade) |
| Search pane open (Ctrl+Shift+F) | 31 ms first frame, 176 ms settled (pane slide) |
| Search "dentist", day vault | results update with each keystroke; settled 272 ms after typing started (7 keys ≈ 266 ms of typing) |
| Search "cedar orbit", 5k vault (2,691 results, load 26) | first results with the first keystroke; list settled ~1.2 s after the last key |
| Backlinks pane open | 143 ms first change, 303 ms settled |
| File context menu (right-click in explorer) | 47–62 ms first frame (1–3 frames incl. harness) |
| Typing: one key to pixels, end of a 1,853-line note / top of it / a 5-line note | 50–55 / 50–67 / 54–62 ms: no difference with note length |

## Findings

### Data loss

1. **An outside change (Sync, git, another editor) that lands while you are typing is silently overwritten.** *Fixed.*
   - Steps:
     1. Open a note and type a sentence at normal speed.
     2. While you are typing, another program rewrites the file (the test added "Synced from phone." under a heading).
     3. Keep typing.
   - Result: the file ends with your typing only. The synced line is gone from disk, and Sync would then push that loss back to the phone.
   - Cause: `NoteEditors.reload` returned straight away when the note had unsaved typing (`dirty` or a save timer or a write in flight), so the outside change was dropped and the next save wrote over it. The save debounce is 300 ms and restarts on every key, so during steady typing the note is "unsaved" all the time.
   - Fix, as it stands after five review rounds (r1 replaced the first fix's character merge; r2 to r4 closed save paths that could still replace, drop, strand or half-write a version; r5 stopped a close from discarding a refused save):
     - **The rule.** Every write of note text that Grove computes from an earlier read carries that read as its base, and the backend replaces the note only while it still holds that text (compared without BOM, with "\n" breaks).
       - This covers an editor save, a save queued during a vault switch and replayed later (also after a page reload), and a link update on a note that is not open.
       - If the note holds anything else, nothing is written, and the text found comes back to be merged.
       - What "only while" means depends on the file system (see "The write itself").
     - **The merge.** It works on whole lines, three ways from the base.
       - Lines only the other writer changed are taken.
       - The same change made on both sides is applied once (a task ticked on both is `[x]`, not `[xx]`).
       - Where both changed the same lines differently (or lines that touch), Grove's lines are kept whole. The whole outside version is first saved as "<note> (conflicted copy <date time>).md" next to the note, shown in the explorer with a notice.
       - No line is a mix of the two ("Meet at 91").
     - **The write itself.** Every step that puts a file on a note's path or a copy's path does it in one step with a finished file, synced before it is published: an exchange, `RENAME_NOREPLACE`, or a hard link. Nothing is created on a visible path and then filled, and no bytes are copied. This is about what another program, or Grove after a process crash, can find on the path. It is not a power-loss guarantee: the exchange and the no-replace publish do not all sync the folder afterwards, so after a power cut a folder entry can be older than the file it names. The crash cases the tests cover are a stopped process.
       - **With `RENAME_EXCHANGE` (ext4, btrfs, xfs, tmpfs).** The check and the publish are two steps. Another writer can replace the note (by rename, as editors and sync clients do) in the instant between them, but its file is not lost:
         - the exchange moves exactly the file that was there to a hidden `.grove-aside` name, which the temp sweep never removes;
         - if that file is not the base, it is moved, bytes untouched, to a conflicted copy, and the editor is told where;
         - nothing is swapped back, so later outside saves are never caught in a rollback.
       - **A missing note** is created only while it is still missing, with `RENAME_NOREPLACE`, else a hard link. A file created meanwhile stays, and is merged.
       - **Without `RENAME_EXCHANGE` (NFS, SMB, most FUSE).** The new bytes are staged first, and the folder is shown to publish without replacing. Then the note is moved aside, checked, and the new bytes go in only while the path is free.
         - The path is empty for that moment; a program that reads it then sees no note.
         - If Grove stops in between, the next open of the vault on the same machine puts the note back while its path is still free. If something new is there, the old note is kept as a conflicted copy instead.
       - **With neither `RENAME_NOREPLACE` nor hard links** (some FUSE file systems), Grove cannot put a finished file on a path without risking another program's file there. Saves that need it, and new notes, are refused with an error naming the file system's limits. The note is left as it is and the editor keeps the typing unsaved (r4; before, an exclusive create made the path visible before its bytes were in). The same refusal comes for a note whose name is too long for an aside name (over about 190 bytes).
       - **Closing with a refused save** (r5). If saves are still failing when the window closes, Grove does not destroy it after the close deadline as before. It asks "Close without saving?", naming the notes, with "Keep open" and "Close without saving". Kept open, the saves go on retrying and the next close asks again.
       - **Typing during the close** (r6). The editors stay editable while the close drains. Right before the window is destroyed Grove checks again for anything still waiting (a key typed after the note flush, while a canvas or settings write held the close), flushes it, and asks if that does not finish clean.
       - **Typing while the window goes** (r7, r8). That check is made just before Grove *asks* for the window to be destroyed. The native window goes away later, and the page takes input until then. So before the check, Grove:
         - blurs the focused field, which commits an IME composition while edits are still taken;
         - shuts one edit gate;
         - cancels drags in progress, so nothing is dropped.

         While the gate is shut:
         - note editors, canvases, drawings, settings and commands refuse edits. A canvas or drawing goes back to what it last accepted;
         - an input guard stops every key, text, composition, clipboard, drag and drop, pointer, click and wheel event. It is the first listener on window from startup, ahead of the command registry's hotkeys.

         The gate opens again only if the window stays: for the "Close without saving?" dialog, or when the destroy request fails. Text from disk is still taken while it is shut. If the freeze itself fails, Grove asks before closing. The whole automatic drain, all passes together, has one 2-second deadline.

         **Accepted multi-step work** (r9). A rename's link updates are accepted when the user says "Update", or at once when links are always updated. From then on they are tracked work:
         - the close waits for them before its last check, and counts them as unsaved until they end;
         - their edits to loaded notes pass the gate, and the close saves what they wrote;
         - still running at the 2-second deadline, they are named in the "Close without saving?" dialog.
         A change the gate does refuse is reported to its caller as not made.
         A vault switch treats the same work as pending (r10, r11):
         - the window that starts the switch waits up to 10 seconds for its own link update, then flushes what it wrote;
         - another window asked to switch refuses at once while its own update runs, and the starting window's notice names that update;
         - while a switch has the window sealed (it may reload at any moment), the "Update links?" question refuses Update, stays open and says why in a notice (r12). An update that meets a seal anyway, between the click and its start, is cancelled before it writes anything, and a notice says its links still point at the old name. No note is left half rewritten, no accepted update is dropped without a word, and nothing waits on a seal that may never lift.
         Notes an accepted update could not read or write are named in a notice: their links may still point at the old name.

         What the gate does not cover:
         - the guard stops only the listed input events, and only the guarded APIs refuse edits. Work that was already running resumes without an input event;
         - work already handed to the backend (a pasted attachment being copied, the rename itself) finishes there or not, as on any close. It is not a pending save;
         - text fields that keep their own value outside these stores, such as a dialog's input. Their input is stopped, but nothing refuses a programmatic change to them.
       - A close that is forced (the process killed, a crash) gets no dialog and loses typing not yet saved.
     - **After a crash.** Every `.grove-aside` name says which machine made it, and carries a seal (48 bits of FNV-1a) of the bytes Grove first put there: a placeholder, or the draft it was about to exchange in. When the vault is next opened on that machine, and the Grove process that made it is gone:
       - the aside is first moved, in one rename, to a name of the recovering process's own, and only the file that move took is judged (r5, r6). That rename is `RENAME_NOREPLACE`, or where that is refused a plain rename onto a fresh name of this process's, never a hard link and an unlink. A writer wrongly taken for dead that moves its note into its aside meanwhile puts it at the old name, which this pass never removes;
       - an aside that still holds Grove's own placeholder or draft is removed: the note was never moved into it, or the draft never went in;
       - any other aside holds a version that was set aside: it is put back while the note's path is free, removed if the note holds the same bytes, or else kept as a conflicted copy.
     - **Delivery.** An outside change that the watcher reports while there is unsaved typing is merged the same way. A write in flight is awaited first, and typing done during the reload's read counts as local.
   - What is not covered:
     - **Writers that do not start from a read.** A restore checks the file's identity instead. Canvas and drawing saves, property edits and attachment writes are not guarded.
     - **No atomic compare-and-swap.** No POSIX call replaces a file only if it still holds given bytes. The guarantee is that a version another program puts on the path by rename in the instant before a save is kept as a copy, not that nothing is written in between.
     - **In-place writers are not safe.** A program that holds the note open and writes into that same file in place, across the moment of a save, writes into the file Grove has just set aside. What it wrote before Grove read the aside is compared as usual; what it writes after can be lost when Grove removes the aside. The guard is for editors and sync clients that save by rename. Keeping the displaced file as a recoverable version would narrow this; it is left as a follow-up.
     - **A crash loses unsaved typing.** A draft that never went in is removed after a crash, as unsaved typing is lost in any crash. A crash in the instant between creating a placeholder and writing it can leave an empty conflicted copy.
     - **The moment the note is away.** Without `RENAME_EXCHANGE`, another program can see the note missing for that moment, and can create a note there. Grove then keeps both.
     - **Shared vaults.** An aside is recovered only by Grove on the machine that made it, and only once the process that made it has stopped. Another machine leaves it alone, so on a vault shared between machines a note set aside by a Grove that crashed stays hidden at its `.grove-aside` name until that machine opens the vault again. A machine with neither a machine id nor a host name never recovers its asides automatically.
       - **Supported:** one machine, or several machines with distinct machine ids (`/etc/machine-id`), each running Grove in one process namespace that can see its own Grove processes.
       - **Not supported for automatic recovery:** machines cloned with the same machine id, containers or sandboxes that share a machine id but not a process list, and machines whose tags collide (32 bits of a hash). There, one Grove can take another's live save for a crashed one. Since r5 recovery claims an aside before judging it, so it never deletes a note moved in meanwhile. It can still put a live save's note back on its path, or keep it as a copy, in the middle of that save. The save then finds the note there and merges, an untested path.
     - **Asides from earlier builds of this branch** (named without a machine tag and seal, before r4) cannot be told apart by owner. Grove leaves them and logs, on every vault open, "A note set aside by an earlier Grove build is still at …". To recover one by hand: if the note it names (`.<note>.<pid>.<nanos>.grove-aside` belongs to `<note>`) is missing, rename the file back to the note's name; otherwise compare the two and keep what you need.
     - **Seals are a hash.** A version set aside whose bytes have the same 48-bit seal as Grove's draft would be taken for the draft and removed. That cannot happen by accident in practice, but a crafted file could do it.
     - **Unsupported file systems.** Where a save is refused (no `RENAME_NOREPLACE` and no hard links), Grove cannot save notes there by this path at all.
     - **Coarse conflicts.** The line-sized rule makes a copy where a character merge would have worked.
   - Tests:
     - `src/reloadPlace.test.ts`, `src/saveMerge.test.ts`, `src/replayBase.test.ts` and `src/editor/merge3.test.ts`.
     - The `write_note_based` tests in `src-tauri/src/vault.rs`:
       - the check;
       - a version that lands between the check and the exchange (kept as a copy), with more outside saves racing it;
       - a large or non-UTF-8 version, kept byte for byte;
       - a crash right after the exchange, and after the move aside, each followed by a restart with and without a note recreated meanwhile;
       - a note created meanwhile;
       - no `RENAME_EXCHANGE`.
     - `vault.rs` (r4): a save on a file system with neither primitive, stopped where the old fallback had made the path visible: refused, and the note left whole after a restart. Recovery that leaves another machine's aside alone, and tells an empty note set aside, a draft and a placeholder apart.
     - `fsutil.rs`:
       - the last no-replace fallback, with a file appearing just before it;
       - a move that cannot be atomic keeps its source, even if the destination is rewritten in place;
       - a publish receipt describes the file on the path.
     - `scripts/test-ra-day.mjs` part 2 types with real keys while an outside save lands between two keys and the watcher is late.
     - Two older tests asserted the lossy behaviour and now assert the merge: `saveLoss.test.ts` ("a reload does not replace text whose save failed") and `readOrdering.test.ts`.

### Broken daily flow

2. **After a restart, a canvas, base or drawing in a split takes over the active pane, so your first keys go nowhere.** *Fixed.*
   - Steps:
     1. Put a note on the left and a canvas (or base) on the right.
     2. Click into the note.
     3. Quit and reopen.
   - Result: the note is back with the right layout, but the canvas pane is active. Typing does nothing, Ctrl+O opens into the canvas pane, and Backlinks says "No file is open".
   - Cause: the saved workspace was correct (`active: 0`). On restore, `pane.ts` focused every board view as it was created, even in a pane that was not active, and the pane's `focusin` handler made that pane the active one.
   - Fix: a board view takes the keyboard only when its pane is the active one.
   - Test: `scripts/test-ra-day.mjs` part 1, for a canvas and a base. It clicks into the note, restores the layout, checks the active pane and focus, and types a real key into the note. A canvas opened in the active pane still takes the keyboard.

3. **A caret moved since the last tab or pane change is not remembered when the window is closed.** *Fixed.*
   - Steps:
     1. Open a note and click or arrow somewhere in it.
     2. Close the window (its X, Alt+F4 or the compositor) and reopen.
   - Result: the caret comes back where it was at the last tab or pane change (often the top of the body), and the scroll position likewise. In the real app the saved `sel` stayed at 66 after the caret had moved to 606.
   - Cause: the workspace is saved 500 ms after a tab or layout change, and on `beforeunload`. Moving the caret is neither, and the Tauri close path destroys the window without a `beforeunload`.
   - Fix: `bindCloseFlush` takes a `remember` step that runs first on every close; `main.ts` passes its workspace save.
   - Test: `src/saveLoss.test.ts` ("a close remembers the workspace…"). Checked in the real app with the fixed build (see the notes).

4. **Closing a display-math block by typing `$$` leaves a stray `$$`.** *Fixed.*
   - Steps: on an empty line, type `$$`, Enter, `x^2`, Enter, `$$`.
   - Result: `$$\nx^2\n$$\n$$`. Enter in `$$|$$` had already put the closer on its own line, so the typed `$$` closed the block and the leftover `$$` became a stray opener under it. Any later `$$` block pairs with it wrongly.
   - Fix: `mathPair.ts` remembers the closing `$$` that Enter in `$$|$$` wrote, mapped through the typing of the body. A `$` typed on the empty line directly above that closer joins the line and steps onto it. Only that closer counts: in review, a line scan also matched the blank line between two finished blocks.
   - Tests: `src/editor/mathPair.test.ts`, plus real keys in `scripts/test-ra-day.mjs` part 3.

### Rough spots

5. **Ctrl+Z on AZERTY closes the tab** (Ctrl+A goes to the Ctrl+Q slot, and so on). *Fixed.*
   - Cause: `CommandRegistry.handleKeydown` also tries the physical key (`event.code`). That is meant for layouts that give no Latin letter, but it ran for every layout: AZERTY's Z sits on the US W key, so Ctrl+Z, which the editor handles and the registry does not, ran "Close current tab". This was found because wtype's mismatched keymap made Ctrl+Z run "Go to tab 1" in the real app.
   - Fix: the physical key is only used when the layout's key is not a Latin letter or digit (for example Cyrillic, or a character that Shift or Alt produced). In review, the hotkey recorder still named AZERTY's Ctrl+Shift+Z as Ctrl+Shift+W; the recorder and the dispatcher now share one naming rule (`pressKey`).
   - Test: `src/commands.test.ts`.
6. **Renaming a note asks "Update links?" although the vault's `.obsidian/app.json` has `alwaysUpdateLinks: true`.** The import notice lists it under "Not imported: alwaysUpdateLinks, promptDelete, showLineNumber, readableLineLength". *Logged for round OB* (reading `.obsidian` settings). Otherwise the rename was right: all 45 links in 45 files were updated, including the quoted YAML list items, and the backlinks pane followed.
7. **Base table shows link properties as raw text** (`[[Ivo Brandt]]` in the owner column) instead of as links. *Logged* (Bases rendering; not a crash or a data risk).
8. **Lists after an empty item:** pressing Enter twice to leave a task list and then typing puts the paragraph directly under the last item. In Markdown it is a lazy continuation of that item; it renders as a separate line only because Live Preview draws it so. This is the same as CodeMirror's markdown keymap; Obsidian does the same. *No change.*

14. **The vault menu slows during a large link update while the renamed note's linked-mentions pane is open.** *Measured in review r11, not fixed.*
    - With 546 linking notes, the update took about 50 s, and a click on the vault name showed the menu 240–465 ms later in its second half. That compares with 94–114 ms when idle.
    - With the right sidebar closed, the same update finished in under half a second, and the menu took 79–97 ms.
    - The pane redraws its whole, growing list of mentions each time a note changes. One redraw per update would remove the cost.
15. **A note created while Grove was closed was not offered to a rename's link update until Grove restarted.** *Seen once in review r10, not reproduced in r11 (500 notes made while closed were all indexed), cause not found.* Such a note is not among the link sources, so the update never tries it and the failure notice cannot name it.

### Polish

9. Link autocomplete: the folder hint sits flush against the name ("Ada ParkPeople/"). There is no gap or second line. *Logged for round RV* (editor feel).
10. Note switch fades the content in over ~100 ms after the first paint at ~50 ms. That is calm, but the content is readable at 50 ms and only fully settled at 150 ms. *Logged for round SM* (switching).
11. A link with a heading shows as `Tax prep#Plan` in Live Preview. Obsidian shows `Tax prep > Plan`. *Logged for round RV.*
12. On the canvas, the edge label "follow up" is drawn under the card it points to and shows only "low". *Logged for round SM* (canvas).
13. The status bar on topic notes says "90 backlinks" for a note linked 90 times from one long note plus a few others. Obsidian counts linking notes, not links. *Logged* (check against Obsidian before changing).

## Things that worked

- The daily note from the template: the date, the long date format and the time all filled in, and it was created in Daily/.
- Link autocomplete, with `]]` paired.
- Typing lists and tasks, with Obsidian-style continuation and exit.
- Inline and display math.
- `{}` pairing inside TeX.
- Pasting an image: it was written to Attachments/ as `Pasted image <timestamp>.png` and embedded.
- Quick switcher, including fuzzy matching and "Enter to create" when nothing matches.
- Search; backlinks; rename with link updates.
- Tabs, a split, a canvas (new text card saved) and a base (table, 10 results).
- Quit with typing in flight: what had been typed was on disk.
- Layout, tabs, split and sidebar state saved in localStorage and back after a restart. The caret too, after fix 3.
- An outside atomic replace of a clean open note showed up in the editor within a second.
- Right-click menus.
- Undo after an outside reload (only your own typing is undone).
