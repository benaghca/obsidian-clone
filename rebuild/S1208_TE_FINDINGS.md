# S1208 TE: vaults, typing, attachments and previews in the real app

**Setup**
- Grove: the real Tauri debug app, on this worktree's Vite, in a private headless sway. Input was real keys, clicks, wheel and drags.
- Files were copied and dragged from a small GTK window that offers what a file manager offers (`text/uri-list`, `x-special/gnome-copied-files`, plain text). RD could not test drops from outside for want of a drag source.
- Obsidian 1.15.1: offline, with a scratch profile, on a copy of the vault.
- Vaults: `/tmp/grove-s1208-te-vault` and `-vault2` (298 files each, `scripts/sb-day-vault.mjs`), plus small ones made during the day.
- Screenshots: `/tmp/grove-s1208-te-shots` (d* Grove before the fixes, e* after, o* Obsidian).

Ranked: crash, data loss, broken daily flow, rough spot. Nothing crashed.

## Fixed

### 1. Data loss: Ctrl+N while Grove is starting loses every saved tab

**Steps**
1. Have a few tabs open. Start Grove (or switch vaults, which reloads the page).
2. Press Ctrl+N before the tabs are back.

**Before:** only the new note is open. All 14 saved tabs were gone, and the empty layout was saved over them. The note also went to the vault's root instead of the folder set for new notes.

**Cause**
- The note is made before the vault's first file listing is in. That listing is then dropped as older than the note, so the file list holds only the new note.
- The layout is restored against that list and drops every tab as missing.
- The settings are not read yet either.

**After:** a command asked for during startup waits, and the last one runs once the vault, settings and tabs are in place. Pressing Ctrl+N throughout a page reload and throughout a cold start kept every tab, and the notes went to Inbox.

### 2. Broken daily flow: files copied or dragged from a file manager do nothing

**Steps**
1. Copy an image and a PDF in the file manager and press Ctrl+V in a note. Or drag them onto the note.

**Before:** nothing, and no message (d24).

**Cause:** WebKitGTK gives the page only a `text/uri-list` type: no files and no text. The page took the paste for an empty one, and never accepted the drag, so it was never dropped.

**Obsidian:** a paste of both embeds them under their own names. (Its drop did not register in this harness.)

**After:** both work. The files are saved in the attachment folder under their own names and embedded at the caret, or where they are dropped. Characters a link cannot hold (`#`, `|`, `[`, `]`, `^`) become a space in the name. A web link dragged from a browser goes in as text.

### 3. Broken daily flow: an image copied from a web page does not paste

**Steps:** "Copy image" in a browser, then Ctrl+V in a note.

**Before:** nothing. The clipboard holds the image and an HTML `<img>`, and Grove left any file that comes with HTML to the text paste, which had no text.

**Obsidian:** `![[Pasted image 20261222170730.png]]`. **After:** the same.

### 4. Broken daily flow: a vault whose folder is gone looks like a first launch

**Steps:** move or rename the last vault's folder (or leave its drive unplugged), then start Grove.

**Before**
- The prompt offered `/home/chris/workspaces/remote/grove-test-vault`, a developer's path built into the app, with no word about the missing vault (d08). The same path was offered on a real first launch.
- After Escape the window had no vault, an empty footer, and a "New note" that did nothing and said nothing (d09, d10).

**After**
- The prompt shows the missing vault's path and why it did not open. The other known vaults are listed under it, one key away (e01).
- A first launch starts with an empty path.
- With no vault open the footer reads "Open a vault", and making a file says that there is no vault to put it in (e02).

### 5. Broken daily flow: a code fence typed under a line of text gets a stray backtick

**Steps:** type `text`, Enter, three backticks, Enter, `x`.

**Before:** `text`, three backticks, then `` x` ``. The third backtick was auto-paired unless the fence began its paragraph.

**After, and Obsidian:** a closed fence with `x` in it.

### 6. Broken daily flow: Shift+Enter in a list drops out of the list

**Steps:** `- x`, Shift+Enter, `soft`, Enter, `more`.

| | Text |
| --- | --- |
| Before | `- x` / `soft` / `more` |
| After, and Obsidian | `- x` / `  soft` / `- more` |

Tasks, nested items and quotes also match Obsidian.

### 7. Rough spot: dead vaults stay in the vault list, and same-named vaults look the same

**Before:** a vault whose folder is gone could not be taken off the list (d07), and two vaults called "Notes" were two identical rows.

**After**
- The notice for a vault that does not open has a "Remove from list" button (e03).
- Manage vaults has "Remove from list" for any other vault, each with its folder (e05). The folder on disk is left alone.
- Vaults that share a name show where they are (e04).

### 8. Rough spot: a file over 20 MB is skipped without a word

**After:** a notice names the file and says why. A file that can't be read or saved is named too.

### 9. Rough spot: typing on while a pasted file is being read

**Before (from the code, and a test with a slow read):** the embed replaced what was typed over the selection meanwhile, and moved the caret back.

**After:** the place is held and follows the edits. If the note was left before the file arrived, a notice says the file is saved but not linked.

### 10. Rough spot: the status bar ignores the selection

**Obsidian:** with two of four words selected, "2 words 10 characters" (o02). **After:** the same.

### 11. Rough spot: the wheel over a page preview's title does not scroll it

**After:** the wheel scrolls the preview from anywhere over it (e06).

## Logged, not fixed

- **The context menu's Paste takes nothing copied in another app**, neither text nor files, in the private session. WebKitGTK refuses `execCommand("paste")` and then the page's clipboard read (`NotAllowedError`), without a word to the user. Ctrl+V works. The menu's paste code is the same as on b0678776.
- **Canvas (TB's area): files dropped or pasted from a file manager.** They still do nothing on a board. `readOutside` in `src/editor/outsideFiles.ts` is ready for it.
- **Dropping files from a slow drive stalls the window** until the drive has answered once for each file. That is Tauri 2.12's own `is_file()` on each dropped path, on the main thread, before an app can stop it. The drop still goes where it was made.
- **Table cells: no attachments.** Pasting an image or a file into a cell does nothing, as before.
- **20 MB limit.** Obsidian has none. Grove's reads for embeds stop at the same size, so raising it is a change on both sides.
- **A file dragged from the vault's own folder is copied** (`x 1.png`) instead of linked.
- **CSS snippets are not applied.** This is a recorded decision (README). `enabledCssSnippets` was not touched by switching vaults.
- **Typing `10. ten` right under a list item is not a list.** GFM: only `1.` can interrupt a paragraph. Obsidian's editor treats it as one.
- **A heading link's preview shows the whole note, scrolled to the heading** (SZ item 5). Obsidian shows the section. The preview is drawn by `embeds.ts` (TC).
- **Ctrl+Home stops at the first line of text, with the note's title just out of view.**
- **A note deleted outside Grove keeps its tab** and its text. Obsidian closes the tab. Typing on would write the note again.
- **Another vault's hotkey pressed during startup is dropped**, because its hotkeys are not read yet.

## Checked and fine

- **Vault switching:** creating, opening by typed path, Browse (the system's chooser opens), and tabs, theme, accent and hotkeys following each vault.
- **Lists:** bullets, numbers and tasks; Tab and Shift+Tab with renumbering, also over several lines; leaving a list; Backspace.
- **Link menu:** notes, aliases, headings and blocks; Enter right after fast typing; Escape; `![[` for attachments.
- **Typing in a 117,000-character note:** 72 keys, from key to frame 15 ms median and 22 ms at most, with no frame gap over 50 ms.
- **Undo and redo** across saves. After an outside change, steps that touch the changed text are dropped by design (`reloadHistory.ts`).
- **Previews:** Ctrl+hover, plain hover in Reading view, scrolling inside, Escape, and leaving with the mouse. They open without animation after the 350 ms hover delay, which stays: it keeps Ctrl+click and Ctrl+O from flashing a preview.
- **Links:** click, Ctrl+click, heading and block links, back and forward.
- **Hotkeys:** new note, close, tabs by number, mode, bold, task, link, settings, graph, search.
