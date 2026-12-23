# S1208 TB — a day in the real app (findings)

A working day in the real Tauri app on a9703856, inside a private headless sway (`ROUND=tb`, its own Wayland socket),
with real keys, clicks, right-clicks, drags, hover and wheel (`scripts/rw-day/in.sh`). Vault:
`/tmp/grove-s1208-tb-vault` (`node scripts/sb-day-vault.mjs … 2026-12-22`, plus a three-group canvas and a drawing).
Obsidian ran beside it on a copy of the vault, with its own profile and no network, for the comparisons below.

Ranked: crash, data loss, broken daily flow, rough spot. "Fixed" means fixed on this branch.

## Crash

### 1. An audio or video file kills the page on a machine without `gst-plugins-good` — fixed

**This machine is one.** `pacman -Qs gst` lists the base, bad-libs and pipewire packages, not "good".

**Steps:** type `![[tone.wav]]` in a note and leave the line, or open the file in a tab. The window freezes for good:
WebKitGTK aborts its page process (SIGABRT in `coredumpctl`, "GStreamer element autoaudiosink not found" in the log).
What was typed since the last save is gone (the test note was 0 bytes on disk), and the window has to be killed. The
note is the active tab in the saved layout, so once the embed has been saved, the next start can abort again.

**Obsidian:** plays it (its own codecs).

**Fix (`media.ts` `canPlayMedia`):** before any player is given a file, the page asks whether it can play WAV, which is
in the same package as the missing element. Where it can't, the embed, the media tab and the Canvas card say "Audio and
video can't play here. Install GStreamer's gst-plugins-good, then restart Grove." Nothing is loaded.

**Not covered:** a web page in a link card or web embed that plays sound by itself would still abort the page; only
the package fixes that. **Worth doing outside this round:** install `gst-plugins-good`, and add it to the package's
dependencies (`packaging/arch/PKGBUILD` has only `webkit2gtk-4.1` and `gtk3`).

## Broken daily flow

### 2. The quick switcher doesn't know aliases or folders, and offers to make a duplicate — fixed

**Steps:** Ctrl+O, type a note's alias ("kick-off"): the only row is "kick-off — Enter to create", and Enter makes a second
note. The same for `Notes/Edges` with `Notes/Edges.canvas` in the vault: Enter made `Notes/Edges.md` beside it.

**Obsidian:** lists the alias with an arrow and the note's path under it; matches the whole path.

**Fix:** aliases (from the properties index the `[[` menu uses) and folder-and-name matches ("meetings grove 90",
"daily 12-22", "Notes/Edges"), after the names that match. A bare folder name does not list the folder, so a note named
like a folder can still be made; "Daily/" does list it. Calmer than Obsidian, whose list fills with scattered letters.

### 3. Canvas cards can't be copied, cut or pasted — fixed

**Steps:** select a card, Ctrl+C, Ctrl+V: nothing. **Obsidian:** pastes a copy in the middle of the view.

**Fix:** Ctrl+C, X and V on cards, with a group's cards and the edges between them. The clipboard gets the cards' text, so
they also paste into a note. Text, addresses and pictures copied elsewhere paste on the board too.

### 4. The drawing editor has no copy, cut, paste or duplicate — fixed

**Steps:** select a shape, Ctrl+C, Ctrl+V, Ctrl+D: nothing; a right-click offers nothing.

**Fix:** all four, and a right-click menu. The clipboard holds Excalidraw's own format, so a copy goes between drawings
and is meant to go to and from Excalidraw (not tried against Excalidraw itself). Labels and bound arrows stay with their
shapes. Text pastes as text, a picture as a picture.

### 5. A PDF card on a Canvas shows "Unsupported file" — fixed

**Obsidian:** shows the PDF in the card, which scrolls once selected. Audio and video cards were the same.

**Fix:** the PDF viewer in the card (it takes the pointer once the card is selected), a player for audio and video, and
"Add media from vault" lists them. At most six pages and PDFs are live on a board at once, as for web pages.

### 6. A presentation from a split fills only its pane — fixed

**Steps:** split a canvas, press F5: the sidebars go, but the other pane stays beside the slide with its controls.
**Fix:** the presented pane covers the window; the split is as it was after Escape. (Obsidian has no presentation mode.)

### 7. A sync ends the presentation — fixed

**Steps:** while presenting, change the `.canvas` from outside. The show stops and the app's window is on the screen.
**Fix:** the show goes on at the same slide, with the new content.

### 8. "Paste" in the right-click menu does nothing with text copied in another app — logged

**Steps:** copy text in another program, right-click in a note → Paste (or on a canvas → Paste): nothing, and no message.
Ctrl+V works in a note. Text copied inside Grove pastes from the menu.

**Cause:** WebKitGTK lets a page read another app's clipboard only through a paste made by the user in an editable field;
`execCommand("paste")` and `navigator.clipboard.readText()` are both refused (`editor/clipboard.ts`).

**Not fixed here:** it needs a Rust command, and `src-tauri` has SF's open work in `lib.rs`. A `read_clipboard_text`
beside `read_clipboard_image` (same `wl-paste` / `xclip` route) used by `paste()` and `readClipboard()` would do it.
Do **not** switch on wry's `enable_clipboard_access`: it would let any embedded web page read the clipboard too.
Ctrl+V on a canvas or a drawing, new in this round, does take outside text.

### 9. A restored graph has no links — logged (SY has the fix)

**Steps:** quit with the graph as the active tab, start again: every note is a loose dot and stays so. SY's branch fixes the
cause (`vault.ts`: the first link read is dropped at startup). Check this once SY is merged.

## Rough spots

### 10. A drawing is blurred above 100% zoom — fixed

A small drawing opens zoomed to fit, so its text and lines were soft from the start. The drawing was always a layer of its
own, which WebKitGTK draws once and enlarges. It is one now only while it pans or zooms.

### 11. A long note on a slide can't be scrolled — fixed

The wheel did nothing over it. It scrolls now, and turns the slide once it has reached the end and rested.

### 12. The pane's header stays on the screen while presenting — fixed

Arrows, "Notes / Talk slides" and the menu sat above every slide.

### 13. A small text card cuts its second line (TA 6) — fixed

**Obsidian** gives up some of the padding in a 60px card and shows both lines whole; so does Grove now. The saved size is
not changed. **Also:** a double-click on a card's top or bottom edge fits its height to its text, as in Obsidian. On the
dot in the middle of the edge it used to add an empty card on top.

### 14. A selected edge's toolbar covers a card's text (TA 7) — fixed

**Obsidian** does the same. Grove now puts the toolbar beside the edge when above it would cover a card.

### 15. A new graph group colours every note until something is typed — fixed

**Obsidian:** a group with no query colours nothing.

### 16. Drawing keys differ from Excalidraw's — partly fixed

O is the ellipse and 1 to 8 and 0 pick the tools, as there. E stays Grove's ellipse (Excalidraw's eraser).

### Left as they are

- The drawing's style panel covers the left of a drawing that was fitted to the view; select something and pan.
- A drawing has no "bring to front / send to back".
- Obsidian's "Convert to file…" on a text card is missing, and so is Alt+drag to copy a card.
- With Attachments off, Obsidian still shows canvases in the graph; Grove counts them as attachments.
- When the page process does die, the window stays frozen; it could offer to reload (Rust, `src-tauri`).
- A change to a drawing on disk while a label is being typed drops what was typed (by design today: the disk wins).

## Checked and fine

- **Presentation:** order by arrows, then reading order; →, Space, n, Home, End, click, right-click, the slide bar,
  Escape; the view comes back as it was. Drawing, web, base, image and note cards on slides.
- **Drawing editor:** rectangle, arrow bound to it, pen, text, a label by double-click, move, resize with the arrow
  following, undo; reopened as it was; embedded in a note and on a canvas.
- **Graph:** Attachments, Orphans, group query, Arrows, text fade, node size, link thickness, Animate, repel force, link
  distance, Restore default settings; all saved in `.obsidian/graph.json`. The colour picker, centre force and link
  force were not tried.
- **Daily notes:** today by command, other days from the calendar, the template filled in; Insert template merges its
  properties; bookmark a note, its menu; outline jumps to a heading in a 21,000-word note; 45 backlinks.
- **Export to PDF** opens the print dialog on the note in light colours; the file itself was not written this time.
- Menus and prompts opened at once, with no animation.
