# S1208 SU findings: table editing left over after SS, then an eleventh real-app day

- **App:** the real Tauri debug build. The Rust side is unchanged since bce0f076 (`git diff bce0f076 1a1a3872 -- rebuild/app/src-tauri` is empty), so SS's debug binary was copied to `/mnt/build/cargo/grove-s1208-su/debug/grove`. It loads its page from this worktree's Vite server (:1420), so every fix below was checked in the same app.
- **Where it ran:** a private headless sway (`WLR_BACKENDS=headless`, its own socket `/tmp/grove-s1208-su-run/wayland-1`, `WAYLAND_DISPLAY` set to that path, `DISPLAY` unset), driven by `scripts/su-day/` (copied from SS's harness). Input was real: a virtual pointer and keyboard (`scripts/ra-day/vinput.py`), with screenshots by grim on the same socket.
- **Vaults:**
  - `/tmp/grove-s1208-su-vault`: small notes for the table problems.
  - `/tmp/grove-s1208-su-day`: the day vault, made with `scripts/sb-day-vault.mjs` for 2026-12-18 (298 files); a pristine copy is in `/tmp/grove-s1208-su-pristine`.
- **Obsidian:** the installed Obsidian ran offline through `scripts/su-day/obsidian.sh`:
  - in its own user and network namespace (`unshare -rn`), so its update check failed with `ERR_INTERNET_DISCONNECTED`;
  - with a scratch home and config in `/tmp/grove-s1208-su-obshome` (the owner's `~/.config/obsidian` was never read or written);
  - on its own vault, `/tmp/grove-s1208-su-obsvault`, in the same private sway, driven by the same real input.
- **Screenshots:** `/tmp/grove-s1208-su-shots`. `d*.png` are Grove; `o*.png` are Obsidian.

Ranked most serious first. Nothing crashed and no data was lost.

## Fixed in this round

### 1. Broken daily flow (SS item 15): at the end of a table that ends the note, typed keys went nowhere

There were three ways into it. All three are fixed in `editor/tables.ts`.

**a. A click below the table.**

Steps: open a note that ends with a table, with or without a final newline. Click below the table and type.

| | Result |
|---|---|
| Grove on 1a1a3872, no final newline | The caret goes to the end of the table's source, under its drawing. No cell opens and the keys change nothing. |
| Grove on 1a1a3872, a paragraph above the table | The typing lands *above* the table (`para\n3\n|a|b|…`). |
| Grove on 1a1a3872, one final newline | The typing goes on the line right under the table, which makes it a new row of the table. |
| Obsidian (o03, o04) | The click adds a line break and puts the caret on a new line under the table; typing goes there. |
| Grove fixed | The click starts a line under the table, after a blank line (`\n\n`, or `\n` when there is already one). Typing goes there (d02, d12 and the day note). The insert is one undo step. |

Grove leaves a blank line where Obsidian adds one line break. Grove's parser follows GFM, where a line right under a table is one of its rows (finding 6); Obsidian's does not.

**b. A caret after a row's closing pipe.** A note reopened with its caret there, Ctrl+End from above a table that ends the note, and a redo (CodeMirror puts the caret at the end of the change) all put the caret inside the table but in no cell. Nothing opened, and typed keys were lost; Left was the only way out.

Fixed: the caret is in that row's last cell, which opens and takes the keyboard.

For comparison, after Ctrl+End to a table that ends the note, Obsidian shows no caret and typing goes into the header's first cell (o10, o11).

**c. A click in a cell that an undo had reopened.** Steps, on a table that ends the note:
1. Click a cell, type, and press Escape.
2. Press Ctrl+Z. The cell reopens with the caret in it.
3. Click that cell and type. Nothing happens; every further click and key in it is lost too.

Cause: the cell passed its click on to the note as a `select.pointer` selection. CodeMirror lets a pointer selection write the page's selection even while focus is in a nested editor. The note then put the page's selection after its drawn table, outside the focused cell, and WebKitGTK dropped typed keys (traced with the probe's `sellog`: a `collapse(.cm-content, 1)` from the note's `updateSelection`).

Fixed: a caret move in a cell reaches the note as a plain `select`.

This one showed only in WebKitGTK (the real app), never in Chromium. The browser test checks the page's selection after the click instead.

### 2. Broken daily flow (ST finding 4): a template inserted with the caret in a table cell broke the table

Steps: put the caret in a table cell, run "Templates: Insert template" and pick a template whose body has more than one line.

| | Result |
|---|---|
| Grove on 1a1a3872 | The body's lines go into the note at the caret: the table is split and the rest spills out under it |
| Obsidian, body only (o06-Plain) | The body goes into the cell, its line breaks as `<br>`: `y## Plain<br><br>line two<br>`. The table stays whole. |
| Obsidian, one line (o06-Oneline) | Into the cell |
| Obsidian, properties and a body (o06-Meeting) | The properties merge; the body is dropped; the table stays whole |
| Grove fixed (d03, d04) | The properties merge, and the body goes into the cell with line breaks as `<br>` and pipes escaped, the same rule as typing or pasting in a cell. The table stays whole, and one Ctrl+Z takes it all back, on disk too. |

Grove keeps the body when the template also has properties, where Obsidian drops it, so nothing the template says is silently lost.

### 3. Rough spot (found on the day, fixed): Ctrl+End and Ctrl+Home in a table cell stayed in the cell

Steps (the day note): with the caret in a table cell, press Ctrl+End, Enter, and type a line.

| | Result |
|---|---|
| Grove on 1a1a3872 | Ctrl+End goes to the end of the cell. Enter then moves to the cell below, and the line is typed into the table (d18, d19). |
| Obsidian (o09) | The table is left, re-padded, and the caret goes to the end of the note: typing lands there |
| Grove fixed | The same as Obsidian, for Ctrl+Home too. Under a table that ends the note, Ctrl+End stops on the line Escape makes. Undo steps back through the new line, the re-pad and the typing. |

### 4. Rough spot (found on the day, fixed): a pipe typed in a cell read `\|` in the drawn table

A cell escapes a typed `|` as `\|`, so it is not read as a column break. Grove then drew the backslash in Live Preview and Reading view (d12, d13). It drew every other backslash escape as well, `\*` included.

Obsidian (o07) shows `Review | merge` in the cell, and `a | b` for `a \| b` in a paragraph.

Fixed (`editor/livePreview.ts`): an escape shows only its character until the caret touches it, as emphasis marks already do (d20).

## Not fixed: steps for another builder

5. **SS item 11: undo through table edits passes through unevenly padded rows** (cosmetic, source only).
   - Steps (the day note):
     1. Type `Lin` in an empty cell, press Tab, type `Pair on search`, then press Escape.
     2. Press Ctrl+Z. It shows `| Lin             | Pair on search                |`.
     3. Press Ctrl+Z again. It shows `| Lin                | Lin                |`.
   - Every state's text is right, and redo returns the aligned table.
   - Not small or safe. Each re-pad is its own undo step on purpose (SS reviews r2 and r3: the first Ctrl+Z takes back the leaving and puts the caret back in the cell). To keep every intermediate state aligned, each undo would have to be followed by a re-pad edit, and that edit would clear the redo stack.
6. **A line typed right under a table, with no blank line, joins the table as a row** (rough spot; Grove's parser follows GFM). Obsidian draws such a line as a paragraph (o04: `|x|y|\n3`).
   - Grove's own ways out of a table (Escape, arrows, Ctrl+End, a click below) all leave a blank line, so this only bites when a user types on that line deliberately or the file came from elsewhere.
   - Matching Obsidian means changing how the Markdown parser continues a table (`@lezer/markdown`'s GFM table extension) for both views. That is too large to make here.
7. **A cell left through the palette or for another pane keeps its row unpadded** (cosmetic, source only).
   - Steps (the day note): type in a cell, then run "Split right" from the palette. The saved row reads `| See [[Grove launch]] for the plan.                   |`, wider than its column.
   - Only Escape, the arrows, Tab, Enter and a click elsewhere re-pad (SS). Re-padding on any loss of focus would also fire for the cell's own `[[` menu and for dialogs that hand the keyboard back, so it needs its own design.
8. **Ctrl+End from above a table that ends the note** puts the caret in its last cell (fix 1b). Obsidian shows no caret, then types into the header's first cell (o10, o11). Grove's behaviour is the clearer one; noted only as a difference.
   - Review r2: the same holds for a table with no body rows and for one whose last row is short (o16, o17). Obsidian puts "Insert template" text into the header's first cell and re-pads, writing the short row's missing cell. Grove puts it in the cell the caret is shown in: the header's last cell, or the short row's missing cell, written with the text. Both keep the table whole.
9. **ST finding 5 (a base row's link has no context menu) and ST finding 6 (no Ctrl+A select-all on a board)** were optional and not done here.
10. **SR item 7 / SS item 14** (typing `|` or `#` while the `[[` menu is open) belongs to the open SN round: not re-checked or touched.
11. **Typing with a selection the drawn table hides is lost or misplaced in the real app** (found checking review r1, older than this round; rough spot, rare).
   - Steps:
     1. In a note that is only `|a|b|\n|---|---|\n|x|y|`, switch to Source mode and press Ctrl+A.
     2. Switch back to Live Preview and type `Z`. Nothing is typed.
   - Backspace and Delete work, because they act on the note's selection. Typed text goes through the page's own caret, and WebKit has no place to draw a selection made only of a block that is drawn over. The same steps on a note with plain text work.
   - With two cursors inside a drawn table (Source mode, "Add cursor below", back to Live Preview), `Z` is typed once, on the blank line above the table.
   - 1a1a3872 behaved the same for both, since no cell opened there either. On efd49b95 a cell opened instead, and the edit went into its text alone, which review r1 found wrong.
   - A fix would turn typed text into an edit of the note's selection when that selection is drawn over. That needs its own design for composition and the input handler, so it is left here.
12. **Ctrl+End and Ctrl+Home across two tables differ from Obsidian in which cell they reach** (difference only, o12–o14).
   - Note: `|a|b|\n|---|---|\n|x|y|\n\nmiddle one\n\nmiddle two\n\n|c|d|\n|---|---|\n|z|w|`.
   - Ctrl+End from the first table: Obsidian types into the last table's header (`| Qc  |`, as in item 8); Grove types into its last cell (`|z|wQ|`).
   - Ctrl+Home from the second table: Obsidian types into the first table's first body cell (`| Hx  |`); Grove into its header's first cell (`|Ha|b|`), which is where the note starts.
   - Both re-pad the table left in both apps.

## Checked and fine on the day (real input, d10–d20)

- **Today's daily note** from the ribbon. A table typed from scratch with "Insert table", Tab and Enter; Escape re-pads it. A typed `|` is escaped in the source and now reads `|` in the drawing.
- **A click below the table** that ends the daily note starts a line under it. The text was saved as `…|\n\nNext: base column widths.`.
- **SS's fixes held:**
  - Ctrl+O right after "New canvas" kept its typing (d14).
  - A note dragged from the explorer onto the board made a file card, saved as JSON Canvas (d15).
  - The Projects base columns fit their first rows (d16).
- **Search by keyboard:** Ctrl+Shift+F found today's note (d17); clicking the hit opened the note at it.
- **Table undo and redo** through two cell edits (finding 5 is the only roughness).
- **Wikilink completion** (`[[Grove la` then Enter).
- **"Split right"** from the palette: both panes show the note (d19).
