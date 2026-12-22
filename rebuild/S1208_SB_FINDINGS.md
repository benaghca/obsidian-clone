# S1208 SB findings: fourth real-app day

Merged main b02b993, real Tauri app (dev-URL debug binary) in a private headless sway
(`WLR_BACKENDS=headless`, its own socket under /tmp/grove-s1208-sb-run). Real pointer and keyboard
input through a virtual keyboard and pointer on that socket. The vault came from
`node scripts/sb-day-vault.mjs /tmp/grove-s1208-sb-vault 2026-12-10`, which is RA's day vault plus
`Notes/Weekly digest.md` (note and section embeds, a folded callout with a nested callout, inline and
block math, footnotes). A second scratch vault at /tmp/grove-s1208-sb-vault2 covered the vault switch.

Ranked: crashes, then data loss, then broken daily flows, then rough spots. There were no crashes
and no data loss: every edit, move, replace and undo below matched the file on disk.

## Fixed in this round

| # | Kind | What | Fix | Test |
|---|------|------|-----|------|
| 1 | Daily flow (navigation) | A click on a heading in the outline, or on a `[[Note#Heading]]` link, put the heading in the **middle** of the view. The outline marks the section at the top edge, so it then marked a heading **above** the one clicked: a click on Section 30 marked Section 28. Obsidian puts the heading at the top. | `noteEditors.glide` and `workspace.jumpTo` take `y`. Outline jumps and heading links use `y: "start"` with no margin. Line and search jumps stay centred. | `scripts/test-s1208-sb.mjs`: outline click, link click from another note, and a `#Heading` link inside the note. Each checks the heading is at the top (0px, was 445px) and is the marked outline row. |
| 2 | Rough spot (search & replace) | In-note replace row: the replace field had no box. The "replace" and "replace all" buttons were lowercase, in the button's default black, which is almost invisible on the dark theme. **Ctrl+H with the caret in the find field did nothing**, because the command was turned off while typing in an input. | The replace field gets the same box as the find field. The buttons say "Replace" and "Replace all", in the normal text colour, with the interactive background. `editor:open-search-replace` is also available when focus is in the active note's own search panel, so a rebound hotkey works there too. | `scripts/test-s1208-sb.mjs`: Ctrl+F, type, Ctrl+H. Checks the replace row opens, the caret moves to the replace field, and nothing is typed into the note. Also checks the box, labels and colour, and that Replace all still replaces. |

The test fails 11 checks on b02b993 (run with `CHECK_SOFT=1`) and passes all 17 with the fix. Both
fixes were also checked in the real app: d-50 (Section 30 at the top, outline marks it) and d-51
(Ctrl+H from find, "humus" typed in a boxed replace field with readable buttons).

## Not fixed: steps for another builder

3. **Enter on an empty `>` line doesn't leave a quote or callout** (daily-flow rough spot).
   Steps:
   1. In a note, type `> [!note] Call`, Enter, `Bring the plan.`, Enter. The line is now `> `.
   2. Press Enter again. Grove leaves a `>` and starts a new `> ` line; it takes a third Enter
      to get out, with a blank line left behind.

   The cause is CodeMirror's `insertNewlineContinueMarkup` (src/editor/config.ts `continueList`): it
   leaves a quote only after two empty quote lines in a row. Obsidian removes the `> ` on the first
   empty quote line. Not fixed here because what Obsidian leaves after it is still open. With the
   `>` removed and no blank line, text typed next would be a lazy continuation of the quote paragraph
   in CommonMark. Check Obsidian's exact result first; then the fix is a small Enter rule ahead of
   `continueMarkup`.
4. **A section embed shows an unresolved footnote raw** (low). In `Notes/Weekly digest.md`,
   `![[Rust ownership#Why it matters]]` shows `[^0]` as raw text, because the definition is outside
   the embedded section. Check what Obsidian shows before changing it. The likely files are
   embeds.ts and the footnote render.
5. **A footnote marker wraps away from its word** (low). In Compost, "…over months, not days.¹"
   breaks with the `1` on the next line next to `#work`: the widget leaves a break opportunity
   before it. Steps: open Notes/Compost in a ~480px-wide split and look at "Why it matters". The
   marker is drawn in Live Preview, which touches livePreview.ts, so it overlaps SA; log only.
6. **The `[[` menu's hint line is cut off in a narrow split** (low). Steps: split right, then in the
   left pane type `![[Grove la` inside a callout. The footer reads "Type | to change displ…". This
   is the link menu (wikilinkComplete.ts / suggest.ts), which overlaps RZ and RW; log only.
7. **Canvas zoom-to-fit in a split puts a card under the controls column** (low). Open
   Notes/Week board.canvas in the right half of a split. The image card sits under the zoom and
   undo buttons at the right edge. Zoom to fit could leave room for the controls column.
8. **Backlinks pane says "No file is open." while a canvas is active** (low). Obsidian lists the
   canvas file's backlinks. Steps: open Week board.canvas with the right sidebar on Backlinks.

## Checked and fine

- Keyboard only: quick switcher (Ctrl+O), command palette (Ctrl+P), and new tab (Ctrl+T). Ctrl+Tab
  wraps through the tabs, Ctrl+1 goes to the first tab and Ctrl+9 to the last. Ctrl+, opens Settings.
- Splits: Split right from the palette. Typing in one pane shows in the other and on disk at once,
  and undo reverts both.
- Multi-window: "Open current tab in new window". An edit in window two is in window one and on
  disk at once.
- File explorer drag and drop: dragging Inbox/Idea 2 onto Daily moved the file on disk.
- Settings: toggling Editor, Line numbers on and off wrote `showLineNumber` to `.obsidian/app.json`
  each time.
- Search and replace: find counts (42/144). Replace all wrote all 144 to disk. Undo and redo of
  Replace all are one step each, also after leaving the note and coming back.
- Undo groups typing by pauses ("alpha beta gamma", pause, " delta epsilon": one undo removes only
  the second part).
- Global search (RT): correct files and snippets; a result click selects the match.
- Outline and backlinks panes: 89 then 91 linked mentions for Compost, with context.
- Embeds of notes and sections, folded callouts, inline and block math, and footnotes render.
- Daily note (palette, "Open today's daily note") uses the template's date, tags and sections.
  Typing a callout, then `![[Grove la`: the menu ranks "Grove launch" first, and Enter embeds it
  inside the callout.
- RU: canvas file cards draw their note, with working links, once zoomed in. A new vault opens on
  an empty tab.
- RD: switching vaults through "Open another vault…" with a typed path works. Beta's backlinks come
  only from the new vault, and switching back restores the first vault's layout.
- Large note: Long reference (21,327 words) opens, scrolls and shows its 40-section outline.
  Jumping to a section works (finding 1, now fixed).

Overlaps with open rounds (logged, not touched): finding 5 (SA, livePreview.ts) and finding 6 (RZ
wikilinkComplete.ts / RW suggest.ts).

Already failing on b02b993 and seen while checking this round (same assertion with and without the SB
fixes): test-r27a "status bar is a right-hand cluster", test-r27g "pills are 13px normal text…",
test-round18 "Reading embedded H1 follows the Reading heading size and padding".
