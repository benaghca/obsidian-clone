# S1208 SV findings: twelfth real-app day

## Setup

- **App:** a debug build of `rebuild/s1208-sv`, built from main aecca256 (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sv`, `--offline`, through gheavy, with `TAURI_CONFIG` pointing the dev URL at :1490). It loads this worktree through Vite on :1490.
- **Session:** a private headless sway (`WLR_BACKENDS=headless`, `WAYLAND_DISPLAY` set explicitly to `/tmp/grove-s1208-sv-run/wayland-1`), started with `PORT=1490 ROUND=sv scripts/rw-day/session.sh`.
- **Input:** real keys, pointer moves, clicks, right-clicks, scrolls and drags through `vinput.py`. Screenshots are in `/tmp/grove-s1208-sv-shots`.
- **Vault:** `/tmp/grove-s1208-sv-vault`, made by `node scripts/sb-day-vault.mjs /tmp/grove-s1208-sv-vault 2026-12-18`. A pristine copy for diffs is in `/tmp/grove-s1208-sv-pristine`.
- **Obsidian:** offline in the same private sway, on a copy of the vault (`/tmp/grove-s1208-sv-obsvault`), with a private HOME and XDG dirs under `/tmp/grove-s1208-sv-obs` and no network (`unshare -n`). Grove and Obsidian were never on screen at the same time.
- **Screenshot names:** `d*` Grove before the fixes (aecca256 sources), `f*` Grove after them, `o*` Obsidian.

The whole first half of the day (d01–d45) ran on unchanged aecca256 sources; no file in the worktree was edited until it ended.

What the day covered:

- **Daily note:** made from the palette's "Open today's daily note". Tasks, with a `[[` link, Tab and Shift+Tab nesting, Enter on empty items, and a `#heading` embed.
- **Arrows onto list items** (the flow ST changed): ArrowUp from a line's start onto a nested task lands after the marker. Other moves follow the goal column. Undo puts the text back.
- **Projects.base:** right-clicks on row links, link properties and cells; clicks and arrows in cells; F2; the palette's current-file commands.
- **Explorer:** right-click menus on a base and on images, and an image dragged into a note.
- **Week board:** Ctrl+A. A card was moved with the arrow keys after closing a note split beside the board, then the move was undone.
- **Splits:** "Split right" from the palette, a tab dragged to the right edge, Ctrl+W in the split beside a board and beside a base, and Ctrl+Shift+T restoring the closed pane on its side.
- **Search:** Ctrl+Shift+F with counts compared against Obsidian, then arrow keys and Enter on the results.
- **Keyboard only:** Ctrl+O and Ctrl+Enter, Ctrl+Tab, Ctrl+E, Ctrl+W, Ctrl+Shift+T twice in order, and Ctrl+N with the title, Enter, and a heading link.
- **Menus:** the first frame after a right-click on a tab already shows the whole menu (f41/d41). Menus have no animation; the only timer is the submenu hover delay, which Obsidian also has.

## Ranked findings

No crash was seen. There is one data-loss risk, which existed before this round. Four other issues are fixed: one broken daily flow and three rough spots.

### 1. Data-loss risk (fixed): renaming a picture gives it a `.md` extension, and its embeds point at a file that no longer exists

Steps:
1. Right-click `diagram-3.png` in the explorer. With this round's menu, or on aecca256 right-click the picture where it is embedded in a note.
2. Choose "Rename...", type `network-diagram.png` and press Enter.

| | Result |
|---|---|
| Grove (aecca256 `renameFile`) | The file became `Attachments/network-diagram.png.md`. Both notes that embed it were rewritten to `![[network-diagram.png]]`, so the embeds pointed at nothing. The file now shows as a note, and anything saved from it would overwrite the picture's bytes. The bytes were still intact here, and the file was moved back by hand. |
| Obsidian | Rename edits `diagram-3` with the extension hidden, and the file stays a `.png` (o19, o20). |

The cause: `renameFile` and `renameError` added `.md` to the new name of every file that is not a canvas, base or drawing.

They now keep a file's own extension. The explorer shows that extension, so typing it again does not double it.

Re-checked in the app:
- `network-diagram` gave `network-diagram.png`, and both embeds followed.
- Typing `diagram-3.png` again restored the file. The vault then matched the pristine copy.

### 2. Broken daily flow (fixed): a base cannot be renamed, and with a base open the current-file commands are missing (SS item 12)

Steps: open `Notes/Projects.base`, then:
- press F2;
- open the palette and type `current file`;
- right-click `Projects` in the explorer.

| | F2 | Palette `current file` | Explorer menu |
|---|---|---|---|
| Grove (d14, d15, d17) | Nothing happens. | "No commands found." | Move, Bookmark, Copy path, Delete. No Rename, Open or Make a copy. |
| Obsidian (o05–o08, o13) | Renames the base (inline, in the header). | Move, Copy path (vault and system root), Delete, Reveal, Make a copy, Save. | Open in new tab / to the right / in new window, Make a copy, Move, Bookmark, Copy path, Open in default app, Show in system explorer, Rename, Delete. |

Since no other way to rename existed, a base could not be renamed from Grove at all. An image's explorer menu had no Rename either (d19), though Obsidian offers it for every file.

Fixed:
- An open base is now the current file, for:
  - Delete;
  - Move;
  - Make a copy;
  - Reveal;
  - both Copy path commands;
  - Rename, which F2 runs in the explorer, as it already did for a board.
- The explorer's menu for a base now has Open in new tab, Open to the right, Make a copy and Rename.
- Every file's explorer menu now has Rename.

Re-checked in the app:
- F2 renamed the base to `Project list` and back, and its tab followed (f07–f09).
- The palette offered all six commands (f10).
- "Make a copy" produced a byte-identical `Projects 1.base` (f11).
- "Delete current file" sent that copy to `.trash`. The vault's `promptDelete: false` skips the question, as Obsidian does.
- The explorer menu showed the new items (f13).

### 3. Rough spot (fixed): a base row's file link and its link properties have no menu (ST finding 5)

Steps: in `Projects.base`, right-click `Grove launch` (a row name), then `Ada Park` (the owner column).

| | Row name | Link property |
|---|---|---|
| Grove (d12, d13) | No menu | No menu |
| Obsidian (o15, o14) | Open in new tab, Open to the right, Open in new window \| Rename..., Move file to..., Bookmark... \| Copy path \| Open in default app, Show in system explorer, Reveal file in navigation \| Delete file | The same, without Delete file |

Both now get Obsidian's menu, apart from the two system items Grove does not have (f03, f04). "Open to the right" on `Ada Park` opened her note beside the base (f06).

Right-clicking a link inside a card property or in Kanban still gives those views' own menus. Cell Cut/Copy/Paste (ST o16) is RY's cell area and is not part of this change.

### 4. Rough spot (fixed): Ctrl+A on a board selects the page's text (ST finding 6)

Steps: open Week board, click empty board space, press Ctrl+A.

| | Result |
|---|---|
| Grove (d26) | The page's text is highlighted across the explorer, search and note panes. No card is selected. |
| Obsidian (o11) | Every card is selected and the selection toolbar shows. Edges are not selected. |

Fixed: every card is selected and edges are left out (f22). The page's text is no longer selected.

### 5. Rough spot (fixed): the search total leaves out matches in file names (ST finding 7)

Measured in Obsidian on the same vault:

| Query | Text matches | Name matches | Obsidian (o02–o04, o09, o10) | Grove before (d20–d22) | Grove after (f23–f26) |
|---|---|---|---|---|---|
| `sourdough` | 169 | 3 file names | 172 | 169 | 172 |
| `"Rust ownership"` | 170 | 3 | 173 | 170 | 173 |
| `"Idea 21"` | 0 | 1 | 1 result | 0 results (the file still listed) | 1 result |
| `Idea 22` | 137 | `Idea 22 - Sourdough` (2), `2026-10-22` (1) | 140 | 137 | 140 |

Obsidian counts the query in each result's file name as one more line. The number beside each file stays its text matches; `Idea 22 - Sourdough` shows 1 in both apps.

Grove now adds the name matches to the total only. The change is in the TS view, so the per-file counts, the Rust search and the search parity corpus are untouched.

## Checked and fine

- **Arrows onto list items** (ST's change): ArrowUp from a line's start onto a nested task landed after the marker, and typing went into the item (d05).
- **Focus after closing a split beside a board:**
  - With a card selected, Ctrl+W in the note beside the board, then ArrowRight twice, moved the card 10 px.
  - Ctrl+Z twice undid both moves.
  - The board file was byte-identical afterwards.
- **Undo close tab:**
  - After closing a split's last tab, Ctrl+Shift+T brought the pane back on its side (d28).
  - Two closed tabs came back in their order (d40).
- **Tabs, keys and reading view:**
  - Ctrl+Tab wraps.
  - Ctrl+E switches to reading view and back.
  - Dragging a tab to the right edge splits (d42).
- **Drag into a note:** a picture dragged from the explorer into a note inserts `![[diagram-0.png]]` where it is dropped.
- **Base cells and arrow keys:** a click on a date cell puts the caret in the date, and the arrows do not move between cells. Obsidian does the same (o16, o17, where Down changed the month until Escape). Not a gap.
- **Menus** open in the first frame after the click, with no animation.

## Logged, not fixed

- **Image explorer menu:** Obsidian also offers Open in new tab, Open to the right, Open in new window and Make a copy for an image (o19).
  - Grove's "Make a copy" (`copyNote`) gives a file without a view extension a `.md` name, so adding it for images needs its own fix.
  - Opening an image in a tab works from a click already.
- **Explorer names:** the explorer shows a non-note file's extension and a type tag (`diagram-0.png PNG`); Obsidian shows `diagram-0 PNG`.
  - Changing the shown name changes what every explorer rename edits, and many tests read these rows.
  - The rename fix above keeps the extension either way.
- **New window:** "Open in new window" is not offered for a base, from either menu. Grove's note window has not been checked with a base, so it is left out, as Grove does for items it cannot do.
- **System items:** "Open in default app" and "Show in system explorer" are missing everywhere in Grove (not this round's).
- **F2 on a board or base** renames in the explorer; Obsidian renames inline in the view's header. This is the behaviour SS chose for boards, kept for bases.
- **SN's area:** SR item 7 / SS item 14 (typing `|` or `#` while the `[[` menu is open) was not exercised.
