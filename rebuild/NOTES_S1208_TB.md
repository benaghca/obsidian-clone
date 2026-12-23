# S1208 TB notes: fourteenth real-app day

Branch `rebuild/s1208-tb`, from main a9703856 (TA merged). The findings, ranked and compared with Obsidian, are in
`S1208_TB_FINDINGS.md`.

## How the day was run

- The debug binary `/mnt/build/cargo/grove-s1208-sv/debug/grove` (no Rust change since its build), its frontend served
  by Vite from this worktree on port 1490, so the app ran a9703856's code and then the fixes as they were made.
- A private headless sway (`ROUND=tb`, socket under `/tmp/grove-s1208-tb-run`). The app, the input driver, `grim`,
  `wl-copy`/`wl-paste` and Obsidian used only that socket. Screenshots: `/tmp/grove-s1208-tb-shots`.
- From the middle of the day Vite ran with SH's read-only page probe (`scripts/sh-real/probe.mjs`), from a config in
  `/tmp/grove-s1208-tb-tools`, for positions, focus and page errors.
- Vault `/tmp/grove-s1208-tb-vault`, its pristine copy beside it. Obsidian on `/tmp/grove-s1208-tb-obsvault`, profile
  `/tmp/grove-s1208-tb-obs`, with no network.

**A slip of mine:** at 08:16 (Dec 22) my first try at that probe config used Vite's default cache folder, which is in the
shared `node_modules`, and cleared its `deps`. RY's full run was going then; Vite builds the folder again by itself, but
if one of RY's scripts failed around that minute with a module that would not load, that is why, and a rerun settles it.
The config has had its own cache folder since.

## Changes

| Finding | Files | What |
|---|---|---|
| 1 crash | `media.ts`, `editor/embeds.ts`, `shell/pane.ts` | `canPlayMedia()`: no player is given a file where the page says it can't play WAV |
| 2 switcher | `shell/switcherItems.ts`, `quickSwitcher.ts`, `prompt.ts`, `propertyIndex.ts`, `editorHost.ts` | Aliases and folder-and-name matches. The prompt opens at once with the aliases it knew and is made again when the current ones arrive. The alias reader moved from `editorHost.ts` to the properties index, so the `[[` menu and the switcher share it |
| 3 Canvas clipboard | `canvas/clip.ts` (new), `cards.ts`, `editing.ts`, `view.ts`, `controls.ts` | Ctrl+C, X, V. The clipboard holds the cards' text; the cards themselves stay in the page and are pasted while the clipboard still holds that text |
| 4, 16 drawing | `drawing/clip.ts` (new), `drawing/editor.ts`, `drawing/view.ts` | Copy, cut, paste, duplicate, a right-click menu, pasted text and pictures, Excalidraw's O and number keys |
| 3, 4 | `editor/clipboard.ts` | `readKeyPaste`: Ctrl+V outside a text field is caught in a hidden one, the only way WebKitGTK gives a page another app's text |
| 5 PDF cards | `canvas/mediaCard.ts` (new), `view.ts`, `cards.ts`, `canvas.css` | PDF viewer or player in the card, through the board's six frame slots |
| 6, 7, 11, 12 | `canvas/presentSession.ts`, `bodies.ts`, `view.ts`, `canvas.css` | The pane covers the window; a redraw resumes the show; the wheel scrolls a slide's note; no header, no selection ring |
| 10 | `drawing/view.ts`, `drawing.css` | `will-change` only while the drawing moves, as the Canvas does |
| 13 | `canvas/spacing.ts`, `editing.ts`, `canvas.css` | A small card gives up padding for its text; a double-click on its top or bottom edge fits it |
| 14 | `canvas/controls.ts` | The toolbar of one edge goes beside it when above would cover a card |
| 15 | `graph/source.ts` | A group with a blank query is left out |

App code without tests: about +880 −80 with the review fixes. No new packages or crates, no Rust change.

- Files stay in Obsidian's formats: JSON Canvas as before; pasted drawing elements are ordinary Excalidraw records.
- Stayed out of SZ (`sidebar.ts`, `dom.ts`, `keys.ts`, `hoverPreview.ts`), SY (`tables.ts`, `vault.ts`), SX (`format.ts`,
  `blocks.ts`, `fileOps.ts`, `menus.ts`), RY (`main.ts`, `vaultWrite.ts`, `bases/cells.ts`) and SF (`src-tauri`).

## Review r1 fixes (REVIEW_TB_r1.md, on 7f118632)

| Item | Files | What |
|---|---|---|
| BLOCKER 1, a shared PDF or recording froze the page | `canvas/mediaCard.ts` | A card subscribes to its file once, when it first loads, and unsubscribes only when it is let go. A reload replaces the player or PDF and leaves the subscription alone |
| BLOCKER 2, a cut deleted although the clipboard refused | `editor/clipboard.ts` (`copyOrCut`), `canvas/clip.ts`, `canvas/view.ts`, `canvas/editing.ts`, `drawing/editor.ts` | The cut waits for the clipboard. Refused: nothing is removed, a notice says so, and the cards copied before are still the ones a paste gives. Document or selection changed while it waited: nothing is removed, and a notice says it was only copied |
| SHOULD-FIX 1, a cut took unrelated edges | `canvas/editing.ts` | Only the cut cards and the edges on them go |
| SHOULD-FIX 2, undo left a picture's bytes in the file | `drawing/scene.ts`, `history.ts`, `editor.ts`, `view.ts` | The files a paste adds belong to its undo step: undo and cancel take them out, redo puts them back. A file the drawing already had stays |
| SHOULD-FIX 3, players and card dragging | `canvas/editing.ts`, `canvas/navigation.ts`, `canvas.css` | A press on audio or video is the player's. So are the arrow keys and Space inside it |
| SHOULD-FIX 4, an exact alias below a longer file name | `shell/switcherItems.ts` | Order: exact file names, exact aliases, then the rest as before |
| SHOULD-FIX 5, incomplete regressions | `scripts/test-s1208-tb.mjs` | See below |

Found while fixing 3: a click on an **unselected** audio card left the card following the mouse. The press selected it,
which made its player clickable, and the player then swallowed the release. Players, PDFs and other frames on cards now
take no pointer from a press on the board until its release (`.canvas-world.is-pressed`). A box selection that ended over
a player had the same fault.

Not done, as only the BLOCKERs and SHOULD-FIXes were asked for: the two NITs. An edge **with a label** still skips the
toolbar placement of finding 14, and `canPlayMedia()` is still a guess from WAV support, tried only on this machine
(WebKitGTK without `gst-plugins-good`).

Checked in the real app (WebKitGTK, private sway): canvas cut, paste, a double cut and undo; a PDF on two cards changed on
disk (no freeze); a picture pasted into a drawing, undone, redone and undone again, with the saved file read each time;
drawing cut and paste; clicking and dragging a PDF card. **Not** checkable there, so only in headless Chromium: the audio
and video controls (no `gst-plugins-good` here), a clipboard that refuses, and a card and an edge selected together.

## Regression tests

`scripts/test-s1208-tb.mjs` (real CDP keys, clicks, double-clicks, drags and wheel on the mock vault; every check is
reported). Its parts are now independent, so one that breaks doesn't hide the next. The same script on each tree:

| App code | Pass | Fail |
|---|---|---|
| this commit | 76 | 0 |
| 7f118632 (before the review) | 53 | 21 |
| a9703856 (before the round) | 16 | 50 |

The totals differ because a part that breaks stops there. On a9703856 the layer check (10), the wheel on an unselected
note's slide (11) and the hidden pane headers (12) now run and fail; the headers are also checked before and after the
show. On 7f118632 the refused, waiting and mixed cuts, the picture undo, the audio card, the box selection over a player
and the PDF on two cards (page frozen) fail. The selection look on a slide has no check on screen: the script only checks
that no card is selected as the show starts.

Unit tests: `switcherItems.test.ts`, `canvas/clip.test.ts`, `drawing/clip.test.ts`, `media.test.ts`, and for the review
`mediaWatch.test.ts`, `editor/clipboard.test.ts` (new) and `drawing/history.test.ts`. With 7f118632's app code 13 of
them fail (4 in `canvas/clip.test.ts`, three of those only because `copyCards` returns something else now).
`readOrdering.test.ts` had an empty graph group matching every note; it now expects that group to be left out.

## Full suite

Run again for the review fixes, on the code of this commit: `tsc --noEmit` clean, then every command of `npm test` and
`posttest` (148), each on its own through `gheavy`: 143 passed. `test-r27a`, `test-r27g`, `test-canvas-notes` and
`test-math` failed, as on main (known). The fifth was `vitest`: 2357 tests passed and one timing limit was missed,
`unlinked.test.ts` "is quick on a long note" (320 ms against 300), in code this branch doesn't touch. `tsc` and `vitest` were
run again on the same code with the machine quiet: all 2358 tests passed. Rewritten screenshots restored.

## Review r2 fixes (REVIEW_TB_r2.md, on 90b159a6)

| Item | Files | What |
|---|---|---|
| 1, a pasted drawing brought a deleted picture's bytes | `drawing/clip.ts` | Reading a drawing from the clipboard keeps only the files its live elements use, as copying one already did (one function does both now) |
| 2, a fast Enter opened the wrong note | `shell/prompt.ts`, `shell/quickSwitcher.ts` | Enter on the first row, while the aliases are still being read, waits for them and takes the first row of the new list, with its Ctrl or Alt as pressed. The menu still opens at once |

What Enter does **not** wait for: a row reached with an arrow key, the mouse or Tab, also when that is the first row
again; a click; Shift+Enter; an empty query; and a file name typed whole, which is first whatever the aliases are. While
an Enter waits the menu stays open, and Escape, typing on or an arrow key calls it off. A row gone to stays selected when
the aliases arrive; before, the first row did not.

Tests: `drawing/clip.test.ts` pastes a whole drawing with a live, a deleted and an unused picture and reads the saved text
after the paste, undo and redo. `test-s1208-tb.mjs` does the same with real keys, and has a part that holds the
properties read: Enter, Ctrl+Enter, a click, arrows and back, Escape, typing on, and a whole file name.

Results, each through `gheavy`: `tsc --noEmit` clean, `vitest` 2359 of 2359, `test-s1208-tb` 89 of 89. The same script on
90b159a6's app code: 82 pass and 7 fail, all of them checks of these two fixes, and the new unit test fails there too.
The 11 other suites that open the switcher or a prompt passed as well (`test-bases`, `-bases-picker-keys`, `-canvas`,
`-r21-bugs`, `-r27e`, `-round21b`, `-s1208-pl`, `-sr`, `-sp`, `-ss`, `-sk`). The rest of `npm test` was not run again.

Two steps of the players part clicked and dragged at fixed places in the window. The tab the new Ctrl+Enter check left
open made the pane narrower, so they hit the board's own buttons and the explorer. They now start from the cards
themselves, and that tab is closed again.

Checked in the real app (WebKitGTK, private sway), with the read held for 2 or 9 s: Enter, Ctrl+Enter, arrows and back,
Escape, a click and an empty query; and a whole drawing pasted from `wl-copy`, undone and redone, its saved file read each
time. No page errors. Unheld, in a vault of 12,000 notes, the first read took about 170 ms, so an Enter waits no longer
than that there.

**A correction:** two Vite servers of mine (ports 1491 and 1490) were still running after the earlier sessions, although
I had taken them for stopped: `session.sh down` stops the pid it noted, which is not Vite's. Both are stopped now, and so
is this round's.

The two NITs of r2 are the ones of r1, and are left as described above.

## Review r3 fixes (REVIEW_TB_r3.md, on bd2d6e50)

A drawing with only deleted elements pasted its whole JSON as a text element, a deleted picture's bytes with it: with
nothing left to paste, `parseClip` answered as for ordinary text. Now text whose `type` is a drawing's is always read as a
drawing (`drawing/clip.ts`), and one with nothing live in it pastes nothing (`drawing/editor.ts`). The same goes for one
whose elements can't be read, or that has no list of them: those went in as text too. No notice is shown.

Tests: `drawing/clip.test.ts` has these cases for both of Excalidraw's types. `test-s1208-tb.mjs` pastes such a drawing
with real keys, compares the saved file's text before and after, then makes an edit and checks that only the edit is saved.

Results, each through `gheavy`: `tsc --noEmit` clean, `vitest` 2360 of 2360, `test-s1208-tb` 92 of 92. The same script on
bd2d6e50's app code: 89 pass and 3 fail, the three new checks, and the new unit test fails there too. The rest of
`npm test` was not run again.

Checked in the real app (WebKitGTK, private sway), pasting from `wl-copy`: the file is the same to the byte after the
paste, a later move saves only the move, and plain text still pastes as text. No page errors. The session is stopped, Vite
too.

The two NITs are those of r1 and r2, and are left as described above.

## Left for later

Findings 8 (menu Paste with another app's text; needs a Rust command) and 9 (SY's fix, check after its merge), the "Left as
they are" list, and `gst-plugins-good` for this machine and the package.
