# Building Grove on Windows

Grove's Rust code type-checks for 64-bit Windows (`cargo check` for x86_64-pc-windows-msvc and
x86_64-pc-windows-gnu, run on Linux). It has not yet been linked, installed or run on Windows:
the steps below are the expected build, and the first build on a Windows PC is also its first test
(see "What was checked, and what was not").

## What you need

- **Rust**, stable 1.88 or newer, from <https://rustup.rs> (the default `x86_64-pc-windows-msvc`
  toolchain).
- **Visual Studio Build Tools** with the **"Desktop development with C++"** workload (the MSVC
  linker and the Windows SDK). rustup offers to install it.
- **Node.js** 22.12 or newer on the 22 LTS line (or 24 LTS), with npm. The locked packages need
  it: Commander asks for 22.12 or newer, Vite for 20.19 or 22.12 and newer.
- **WebView2**. It ships with Windows 11; on Windows 10 it comes with Edge, or install the
  Evergreen Runtime from Microsoft.
- Git.

## Build

In a Developer PowerShell, PowerShell or cmd:

```
git clone https://github.com/benaghca/obsidian-clone.git
cd obsidian-clone\rebuild\app
npm install
npx tauri build
```

The top folder of the repo holds Cinder, an older app; Grove is only `rebuild\app`.

`npx tauri build` builds the page (`npm run build`) and then the app. The first build takes a
while. Tauri downloads WiX and NSIS itself the first time it makes the installers.

## Where it ends up

- The app: `rebuild\app\src-tauri\target\release\grove.exe`. It runs as it is; no install
  needed.
- Installers: `rebuild\app\src-tauri\target\release\bundle\` (`msi\` and `nsis\`).

If making the installers fails (no network for the WiX or NSIS download, say, or the MSI step
on a Windows without the optional VBScript feature), the exe above is already built by then.
`npx tauri build --no-bundle` builds only the exe; `npx tauri build --bundles nsis` makes only
the NSIS installer.

## What was checked, and what was not

Grove has not yet been built or run on a Windows machine. On Linux, `cargo check` for
`x86_64-pc-windows-msvc` and `x86_64-pc-windows-gnu` (library and tests) passes, and every Linux
test still passes. Not run: the native MSVC build and its linking, the icon and version resource,
the installers, the Rust tests on Windows (including the Windows-only ones for case-only renames,
junctions and folder handles), the file watcher, and the app itself in WebView2. See
`rebuild/NOTES_S1208_SF.md` for the full list.

## Known differences on Windows

- **Notes save** by moving the old note aside, checking it, and putting the new one in place
  only while the path is still free (the steps Grove takes on a network drive on Linux). Grove
  first holds the old note so that no other program can write to it, move it or delete it, then
  moves it aside through that hold, and every later step (the check, putting it back, keeping it
  as a conflicted copy, removing it) is on that same file. The new text is written to a hidden
  temporary file that Grove holds the same way from when it makes it until it is in place, so
  what goes in is what Grove wrote, and a failed save removes only that file. What that does and
  does not promise (none of it has been tried on Windows yet):
  - A version another program saved just before Grove's save, by replacing the file or writing
    into it, comes back to the editor to merge or is kept as a conflicted copy. One that differs
    from what Grove read only in its line endings or byte order mark matches the editor's text,
    so the save goes in, and those exact bytes are kept as a conflicted copy. A program that
    still has the note open for writing makes Grove leave the note where it is and save nothing
    (the save says the note is open in another program); what that program writes later lands
    in the note. Any other reason Grove cannot hold the note is reported as it is. Grove cannot
    see a program that writes in some other way than through the file system (a sync client that
    replaces files below it, say).
  - For a moment the note's path is empty. A program that opens the note in that moment (a sync
    client, a backup) finds no file.
  - If the first move fails (another program has the note open without letting it be moved;
    some sync clients and virus scanners do), nothing has changed: the save fails and says so.
  - If a step fails after that, Grove moves the note back and says so. If even that move fails,
    the message names the hidden `.grove-aside` file next to the note that keeps it.
  - If Grove stops in between, the old note stays at that aside name. The next time this PC's
    Grove opens the vault it holds the aside as a save does before judging it, and judges only
    what it holds:
    - an aside that still holds only what Grove itself put there (an unpublished draft, or the
      placeholder an earlier build made) is removed, whether or not a note is at its path;
    - otherwise it goes back while the note's path is free;
    - when a note is there, Grove holds that note too (never through a link), and removes the
      aside only while both are held and hold the same bytes, so neither can change or go in
      between; a note that differs, or that Grove cannot hold, gets the aside as a conflicted
      copy beside it.
    An aside Grove cannot hold (a program that had the note open still has it open for writing)
    is left as it is, for a later open; one it holds but cannot read is kept under a new hidden
    aside name. An aside from
    another PC, or from a Grove still running, is left alone; one Grove cannot move back (the
    move fails) stays as the aside. The new text of the save that was cut short is lost; the
    editor still holds it.
  - A read-only note saves, but its old copy cannot be removed and stays at its aside name. The
    next vault open keeps it as a conflicted copy when the note holds other bytes; when it holds
    the same bytes, the old copy cannot be removed then either and stays at a hidden aside name.
  - Windows cannot flush a folder's entries, so a rename is as durable as NTFS makes it on its
    own. What a power cut right after a save leaves has not been tested.
- **Restoring a File recovery snapshot over a note that exists** takes the same steps: the note
  is held, moved aside and checked, and the snapshot goes in only while the path is free. A
  version saved meanwhile by another program is stored in File recovery first, or put back; one
  created at the path in that moment stays, and the restore reports a conflict. A note open for
  writing in another program is left as it is and not restored over. File recovery keeps a
  note's text as the editor shows it (plain line endings, no byte order mark), not its exact
  bytes, and a version that differs from one the editor already holds only in those is taken as
  that version.
- **Property edits** take the same steps too: the note is replaced only while it still holds
  exactly what Grove read; otherwise Grove reads it again. If another program puts a file at the
  note's path while it is empty, that file stays and the version Grove set aside is kept beside
  it as a conflicted copy. A note Grove cannot hold is put back and the edit fails with the
  reason; if it cannot be put back either, the message gives both reasons and names the aside
  that keeps the note.
- **Folders are held while Grove changes a note or file in them.** The vault folder itself is
  opened by its path and trusted, as on Linux. A save, restore, property edit, new note, new
  file, new folder, rename or delete then opens every folder from the vault down to the one it
  changes, each inside the one above, refusing a symbolic link or junction on the way, and holds
  them so that no other program can move or delete them until the change is done. Every file step
  of the change (the temporary file, the move aside, putting the new file in, moving back, the
  conflicted copy, a removal, a new folder) is then made inside those held folders by their
  handles, never by their paths again, and a change in a vault folder that is not held is
  refused. The note's own reads and checks before a save or property edit (is it there, is it a
  folder, its text) are made the same way and never through a link. So a folder swapped for a
  link to somewhere outside the vault before Grove holds it is refused, and one turned into a
  junction where it stands afterwards (possible only while it is empty) does not redirect the
  change. A folder another program holds open with delete access (in the middle of moving it,
  say) makes the change fail. What still goes by path: the search index's reads after a change
  (which skip a path that runs through a link or junction, but can be raced), and reads outside
  a change. When the vault opens, the cleanup of Grove's leftover temporary files and the
  recovery of interrupted saves walk the vault the same way: the vault folder is held and listed
  through its handle, and each folder below is opened from the handle that listed it and held
  before it is listed; a folder that cannot be held (swapped for a junction meanwhile) is
  skipped. Grove knows a held folder by its path in another case or with the `\\?\` prefix,
  but not by another name for the same folder (an 8.3 short name, another drive letter or share
  mapped to it): a change spelled that way is refused.
- **A save without a base** (a Bases cell or view, and other writes that do not come from the
  editor) moves the old note aside and holds it too. The new text goes in only while the path is
  free; the old version is removed only when it is exactly what Grove read before writing, and
  otherwise kept beside the note as a conflicted copy. A file another program puts at the path
  in that moment stays, and the save reports that the note changed on disk. A conflicted copy is
  listed at once and announced to every window. Once the new text is in, the save counts as done
  even if no copy can be made; that version then stays at its hidden `.grove-aside` name, and the
  next vault open keeps it as a copy. On Linux such a save
  renames over the note, as it always has: a version another program wrote between Grove's read
  and its write is replaced unseen there. The one place Grove replaces a file without keeping
  what it displaces, on Windows as on Linux, is an attachment it was asked to replace (pasting or
  dropping a file over an existing one and choosing to replace it).
- **Renames and moves to the trash never replace.** A file that arrives at the new name, or at
  the trash name, after Grove checked that it was free makes the move fail, and both files stay.
  A rename that only changes the case of a name goes the same way: Windows lets an entry take
  its own name in another case, and a distinct file at that name (in a case-sensitive folder)
  makes the rename fail. A new file Grove was not asked to replace, and a new folder, are put in
  only while the name is free; a folder another program made there first is "already exists".
  Where the file system cannot rename without replacing at all, these fail; Grove has no fallback
  on Windows.
- **Deleting for good** (the "Permanently delete" setting) holds each folder from when Grove
  opens it until it is removed: no other program can move it or delete it meanwhile, it is
  emptied through that handle, and removed through the same handle, never opened by its name
  again. Each file is removed through the handle it was opened with; a link or junction is
  removed itself.
- **Temporary files** (`.<name>.<PC>.<process>.<time>.grove-tmp`) carry this PC's name. When a
  vault opens, Grove removes only its own temporary files left by a Grove that is no longer
  running; one from another PC sharing the vault, or one named by an earlier build without the
  PC, is left alone.
- **Conflicted copies** keep the note's extension, so they show in the file list and in search
  like any note (`Note (conflicted copy 2026-12-11 0930).md`). No automatic cleanup of Grove's
  removes them; they are ordinary notes, to move or delete as any other. Each property edit
  retry, save and recovery that keeps a version adds one, so several can gather next to a busy
  note. Up to 50 can share one minute's name; after that the version stays at its
  hidden `.grove-aside` name for the next vault open.
- **Cloud files (OneDrive and other providers).** Where Grove opens a file or folder without
  following links (restores, recovery, history, holding a note, and every folder above a note it
  changes), a cloud file or folder is used only when all of it is on this PC; one not yet
  downloaded, and any other kind of reparse point, is refused rather than followed. Opening a note
  in the editor downloads that note, but not necessarily its folder: in a OneDrive folder that is
  only partly on this PC, saving, renaming or deleting a note there can fail until the folder is
  made available offline ("Always keep on this device"). Not tried on Windows yet.
- **Settings in `.obsidian`**: Windows cannot swap two files in one step, so Grove does not
  replace an existing `.obsidian` settings file (Obsidian could lose a change it makes at the
  same moment). A setting changed in Grove applies and is kept in Grove only, so Grove's and
  Obsidian's settings for that file drift apart until it is changed in Obsidian; Grove says so
  once. Grove's own settings (`.grove`) save as usual.
- **PDFs** are not shown: Grove's viewer guard is written for WebKitGTK (Linux) only and has no
  WebView2 form yet (WebView2 itself can show PDFs), so a PDF shows Grove's "viewer unavailable"
  fallback. Fine for Markdown work; a real gap for a vault of PDFs.
- **Embedded web pages**: the main window may load only Grove itself (an embed's site cannot
  replace Grove's page). Unlike on Linux, Grove does not see where an embed frame navigates
  after it loads; the page's content security policy still limits which sites a frame may load.
- Spellcheck uses WebView2's own; Linux-only graphics settings (frame pacing, vblank) do nothing.
- File names Windows cannot hold are refused when you create or rename: a trailing dot or
  space, `* ? " < > |`, and device names such as `CON`, `NUL`, `COM1`. Renaming a note to the
  same name in another case (`note` to `Note`) works.
