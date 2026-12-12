# S1208 SN findings: a sixth day in the real app, on main c676adb8

A day lived in the real Tauri app on merged main c676adb8 (the frontend is this worktree's Vite
server, which is c676adb8 plus the SN fixes; the Rust side is a debug build of c676adb8,
`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sn`, with its `devUrl` port pointed at the private
Vite). Only a private headless sway was used (`WLR_BACKENDS=headless`, its own `XDG_RUNTIME_DIR`
and socket under `/tmp/grove-s1208-sn-run`); `grim` and the input driver (RA's virtual pointer and
keyboard, `scripts/ra-day/vinput.py`) only ever saw that socket. Vault: `/tmp/grove-s1208-sn-vault`
(SB's day vault, `scripts/sb-day-vault.mjs`, today 2026-12-12).

The weight was on what earlier days covered least: a narrow split with a long session in it,
quit and reopen with a split layout, the calendar, creating a note with a title, renaming from the
explorer, drawing on a canvas, a base cell edit, a task toggled inside an embed, the graph, and
Settings.

## Findings

| # | Rank | Finding | State |
|---|------|---------|-------|
| 1 | Broken flow | Hovering a footnote marker never shows its popover (Reading view, and Ctrl+hover in Live Preview) | **Fixed** |
| 2 | Rough spot | Footnote marker wraps away from its word (SB 5) | **Fixed** |
| 3 | Rough spot | `[[` menu's hint cut off in a narrow split (SB 6); the whole menu was clipped by the pane | **Fixed** |
| 4 | Rough spot | Settings, General: "Settings Obsidian has too are read from and saved to…" is not a sentence | **Fixed** |
| 5 | Broken flow (low) | `[[` in a new Canvas text card shows almost nothing: the menu is clipped to the card | Logged |
| 6 | Rough spot | A pane under about 300px wide wraps its text wider than the pane and scrolls sideways | Logged |
| 7 | Rough spot | In a narrow `[[` menu a long row is cut off at the menu's edge instead of ending in an ellipsis | Logged |

No crash and no data loss turned up. Quit and reopen restored the two-pane layout, the tabs, the
pane widths and the caret. The rest of the day was fine, as listed under "Checked and fine".

### 1. Footnote popovers never open (fixed)

Found while checking that the marker still works after finding 2; the popover was already gone on
c676adb8.

**Steps:** open Notes/Compost in Reading view and hover the `1` after "not days." (Live Preview:
hold Ctrl). Links in the same note preview on hover; the footnote shows nothing.

**Cause:** `hoverPreview.ts` finds the editor of the hovered element with `EditorView.findFromDOM`.
CodeMirror 6.43's version only knows the editor's own nodes (lines, marks, widgets) or the editor's
root, so for the link inside the marker's widget (`a.cm-footnote`) it returned null, the hover was
"not in Reading view" (no editor), and nothing opened. (A debug label in the real app printed
`view=false reading=false` for the marker.)

**Fix:** `editorOf(el)` starts the lookup from the element's `.cm-editor` root.

**Test** (test-s1208-sn.mjs): plain hover in Live Preview opens nothing, Ctrl+hover opens the
popover with the note's text, it closes when the pointer leaves, a plain hover in Reading view
opens it, and a click on the marker in Reading view scrolls to the note. With c676adb8's
hoverPreview.ts the hover checks fail.

**Checked in the real app** (WebKitGTK): hovering the marker in Reading view now opens "From a
conversation with Lena Varga." as a popover; the same hover showed nothing before.

### 2. Footnote marker wraps away from its word (fixed)

**Steps:** open Notes/Compost in a split about 480px wide, "Why it matters": "…over months, not
days." is followed by the superscript `1`. At one width the `1` lands alone on the next line, next
to `#work`. In the real app the pane was dragged to the width where "days." fits and the marker
does not (the divider at about x=822 in a 1600px window); the `1` was alone on the second line, before `#work`.

**Cause:** the marker is a replace widget, and CodeMirror draws a zero-width `<img>` buffer on each
side of an uneditable widget. A line may break at both buffers.

**Fix:** `footnoteDecorations` (footnoteView.ts) adds a mark around the word before the marker and
any punctuation right after it (`cm-footnote-keep`, `white-space: nowrap`; editor.css). The mark
has `inclusiveEnd` because CodeMirror leaves a mark that ends exactly where a replaced range ends
out of the widget. It is capped at 24 characters before and 12 after, so a long unbroken token can
still break. Live Preview and Reading view share the decoration; a marker whose source is shown
(caret on it), an unresolved footnote (plain text) and a marker with no word beside it get no mark.
The widget, its hover popover and its click are untouched.

**Checked in the real app** at the same width: "days.¹" stays together, "#work" wraps alone, in
Live Preview and Reading view. A first attempt without `inclusiveEnd` marked only "days." and left
the marker out of the mark; a debug label showed the marker's parent was the outer reading-text
span, which is how that was found.

### 3. The `[[` menu in a narrow split (fixed)

**Steps:** split right, drag the divider until the left pane is about 350px wide, in the left pane
type `![[Grove la`. The menu was drawn 480px wide from the caret and the pane clipped it: the rows
lost their right side and the footer read "Type # to link heading Type ^ to link blocks Type | to ch".

**Fix:** the link menu now fits its pane. `wikilinkComplete.ts` measures the pane (the editor's
`.workspace-leaf`) and sets `--link-menu-room` on it (set when the menu opens, and again when the
pane or window resizes while it is open); editor.css caps the menu's `max-width` by it. `menuShift`
keeps the menu's left edge inside the pane as well as the window. The hint's three parts are
`nowrap` spans in a footer that may wrap, so in a narrow pane they sit on two or three lines. At
normal widths nothing moves: the menu is as wide as before, the hint is one line (the room only
caps, never widens).

**Checked in the real app:** a 356px pane (the menu 347px wide inside it, the hint on two lines, rows whole) and a
270px pane (hint on three lines). Menus still open instantly: no transition or animation, and the
list is placed in the same frame as before.

### 4. Settings copy (fixed)

General → "Settings folder" said "Settings Obsidian has too are read from and saved to this vault's
.obsidian folder, so Obsidian and Grove always match. Grove's own are plain JSON files in its
.grove folder." It now reads "Settings that Obsidian also has are read from and saved to this
vault's .obsidian folder, so Obsidian and Grove always match. Grove's own settings are plain JSON
files in its .grove folder." (`OBSIDIAN_FOLDER_NOTE` in settings/obsidian.ts; sections.ts uses it.)

### 5. `[[` in a new Canvas card shows almost nothing (logged)

**Steps:** new canvas, double-click the background to make a text card (default size), type
`Sprint idea: [[Grove la`. Only a sliver of the menu shows under the card's bottom edge; Enter
picks "Grove launch" all the same (RZ's rule: only a choice that shows is picked, and the first
row's top does). Obsidian draws the suggestions over the board, unclipped.

**Cause:** the card's editor draws the menu inside its own DOM, and the card clips. RZ built its
Escape, Enter and Tab rules on that clipping (src/canvas/cards.ts `escapeGoesToMenu`,
`selectedOptionShown`, test-table-links.mjs), so changing the tooltip's parent to the page body
(unclipped and unscaled) means revisiting those rules and their tests; not small, not done here.

### 6. A narrow pane wraps wider than it is (logged)

**Steps:** split right, drag the divider until the left pane is about 270px wide, open Git
internals v2 (Notes). The visible text area is about 244px, but lines wrap at about 280px, so the
end of "Negotiation, a cousin idea and Search…" is cut and a horizontal scrollbar appears under the
pane. Panes of 340px and wider wrap correctly. The Properties block wraps its values under the
names as Obsidian does.

### 7. Long rows in a narrow `[[` menu are cut off (logged)

**Steps:** as in 3, in a pane of about 270px: "2026-11-11 Grove launch sync 90" ends at the menu's
edge with no ellipsis. Obsidian wraps such a row onto a second line. Low: the menu is usable, and
rows pick as usual.

## Checked and fine

- Quit by closing the window, reopen: the two panes, their widths, the tabs and the caret came back.
- Calendar view from the palette ("Daily notes: Open calendar"); clicking today's date made
  Daily/2026-12-12.md from the template (date, tags, sections). Typing `[[Grove la` + Enter wrote
  `[[Grove launch]]`, `#work` after it was kept; the file on disk matched.
- New note with a title: a title with `: ? " < > |` is refused with "File name cannot contain any of
  these characters" and the note stays Untitled; Grove forbids only `\ / :` and control characters
  in a name, which is what Obsidian does on Linux and macOS.
- Rename from the explorer (F2): Git internals → Git internals v2 updated `[[Git internals]]` in
  Compost on disk, and the open Compost pane showed the new link at once.
- Global search with `tag:#work path:Notes`: the right files and match lines, 242 results.
- Base (Notes/Projects.base): 10 rows; editing a Status cell to "done" wrote `status: done` into
  the note.
- Embed: ticking a task inside `![[Grove launch]]` in Weekly digest wrote `- [x]` into Grove
  launch.md.
- Canvas: a new canvas, a text card by double-click, a note dragged in from the explorer.
- Graph view of 286 notes drew and was usable. Settings opened from the gear; General, Editor and
  the others listed.
- Quick switcher (Ctrl+O): "hiring lo" ranks Hiring loop first with its folder under it and the key hints
  in the footer; Enter opened it. A query that matches nothing ("Zzq plan") + Shift+Enter made
  Inbox/Zzq plan.md and opened it.
- Moving a note: dragging Grove launch from the explorer onto the Inbox folder moved the file on
  disk (Notes → Inbox). `[[Grove launch]]` in the daily note and `![[Grove launch]]` and
  `![[Grove launch#Plan]]` in Weekly digest are written by shortest name, so none changed, and the embeds
  still drew the note with its tasks and image.
- Lists: Enter continues a bullet, Tab nests it, Enter on an empty nested bullet outdents it.

## Not the SN items (left alone)

SB's findings 3 (Enter on an empty `>` line), 4 (unresolved footnote in a section embed, SL),
7 and 8 are other rounds' or older, and were not touched.
