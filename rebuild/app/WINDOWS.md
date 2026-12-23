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
  - If Grove cannot hold the note or move it aside (another program has it open for writing, or
    without letting it be moved; some sync clients and virus scanners do), nothing has changed:
    the save fails and says so.
  - If a step fails after that, Grove moves the note back and says so. If even that move fails,
    the message names the hidden `.grove-aside` file next to the note that keeps it.
  - If Grove stops in between, the old note stays at that aside name. The next time this PC's
    Grove opens the vault it holds the aside as a save does before judging it, and judges only
    what it holds, and only when it is still the file the walk listed (one put at its name since
    is left as it is):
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
  version saved meanwhile by another program is stored in File recovery first, or put back. That
  version is written to a temporary file Grove holds from its creation and goes in under a
  snapshot number nothing has, through that file's handle; a snapshot that appears at that number
  meanwhile stays, and the version takes the next one. Only once it is stored does the restore
  remove the version it set aside. One
  created at the path in that moment stays, and the restore reports a conflict. A note open for
  writing in another program is left as it is and not restored over. File recovery keeps a
  note's text as the editor shows it (plain line endings, no byte order mark), not its exact
  bytes, and a version that differs from one the editor already holds only in those is taken as
  that version.
- **Property edits** take the same steps too: the note is replaced only while it still holds
  exactly what Grove read; otherwise Grove reads it again. If another program puts a file at the
  note's path while it is empty, that file stays and the version Grove set aside is kept beside
  it as a conflicted copy. A note Grove cannot hold is left where it is and the edit fails with
  the reason. If a later step fails, the note is put back; if it cannot be put back either, the
  message gives both reasons and names the aside that keeps the note.
- **Folders are held while Grove changes a note or file in them.** The vault folder itself is
  opened by its path and trusted, as on Linux. A save, restore, property edit, new note, new
  file, new folder, rename or delete then opens every folder from the vault down to the one it
  changes, each inside the one above, refusing a symbolic link or junction on the way, and holds
  them so that no other program can move or delete them until the change is done. Every file step
  of the change (the temporary file, the move aside, putting the new file in, moving back, the
  conflicted copy, a removal, a new folder) is then made inside those held folders by their
  handles, never by their paths again, and a change in a vault folder that is not held is
  refused. The checks a change makes before it starts (is the note or file there, is it a
  folder, the note's text, whether a rename only changes case) are made the same way, on the
  entry itself, never through a link. So a folder swapped for a link to somewhere outside the
  vault before Grove holds it is refused, and one turned into a junction where it stands
  afterwards (possible only while it is empty) does not redirect the change. A folder another
  program holds open with delete access (in the middle of moving it, say) makes the change fail.
  Grove finds a held folder by a folded spelling of its path (case folded as Rust folds Unicode,
  which approximates how Windows compares names; `/` or `\`, a trailing separator and the
  `\\?\` prefix ignored), and detects collisions among the folders it holds: two held folders
  whose names differ in case only (a case-sensitive folder) share that spelling, and a change
  that would hold both (a move from `Work` to `work`) is refused, never made in either, and
  before any missing folder is made for it, also when the clash is in a folder above the missing
  one. A change spelled some other way that reaches a held
  folder (an 8.3 short name, another drive letter or share mapped to the vault, a link to a
  vault folder) is refused when the folder it is in, or one above, opened by its path, is a held
  one; that check is best effort: it goes by path and can be raced. What else still goes by
  path, outside these guarantees: the vault folder's own check when it opens (it is resolved
  once, by path, and trusted); the path checks a property edit and a move make before they hold
  anything; the choice of a free name in the trash; the search index's reads after a change,
  including a moved file's or folder's (they skip a path that runs through a link or junction,
  but that check comes before the reads and can be raced, so a folder changed above a moved one
  in that moment can make the index read the wrong file, or one outside the vault); and reads
  outside a change. What a save, restore, property edit, rename, move to the trash or delete
  removes or replaces is always reached through held handles. When the vault opens, the cleanup
  of Grove's leftover temporary files and the recovery of interrupted saves walk the vault the
  same way: the vault folder is held and listed through its handle with each entry's identity,
  and each folder below is opened from the handle that listed it, held, and checked to be the
  folder listed before it is listed in turn; a folder that cannot be held, or is not the one
  listed (swapped for a junction or another folder meanwhile), is skipped.
- **A save without a base** (a Bases cell or view, and other writes that do not come from the
  editor) moves the old note aside and holds it too. The new text goes in only while the path is
  free; the old version is removed only when it is exactly what Grove read before writing, and
  otherwise kept beside the note as a conflicted copy. A file another program puts at the path
  in that moment stays, and the save reports that the note changed on disk. Once the new text is
  in, the save counts as done even if no copy can be made (every copy name of the minute taken);
  that version then stays at its hidden `.grove-aside` name. Such a save has no place to show
  that name (a Bases cell, say), so Grove writes it to its log; an editor save that keeps a
  version at a hidden aside the same way tells the editor its name. The next time this PC's
  Grove opens the vault, once no Grove that made it is running, it keeps that aside as a
  conflicted copy if the note then holds other bytes, and removes it if the note holds the same
  bytes; if it still cannot make a copy, the aside stays. An aside Grove meant to remove (its
  version was exactly what Grove read) but could not (a read-only file) is written to the log too,
  and the next open tries again. Hidden asides are never announced to other windows as new notes.
  On Linux such a save renames over the note, as it always has: a version another program wrote
  between Grove's read and its write is replaced unseen there. The one place Grove replaces a
  file without keeping what it displaces, on Windows as on Linux, is an attachment it was asked
  to replace (pasting or dropping a file over an existing one and choosing to replace it). On
  Windows the new file is written first; then the file at the name is held (that hold, not an
  earlier look, decides whether there is one to replace) and moved aside through the hold, so
  nothing can write to it, move it or delete it until Grove lets it go. The new file is put in
  only while the name is free, and only then is the old one removed, through its hold, while the
  new one is still held (it cannot be moved or removed in that moment). If the new
  file cannot go in, the old one goes back; if another file took the name in that moment, that
  file stays, the old one is kept beside it as a conflicted copy, and the paste says the name
  already exists and where the old file is. A crash in between leaves the old file at a hidden
  aside name, which the next vault open puts back (or, if the new file is already in, keeps
  beside it as a conflicted copy). When nothing was there to replace, the new
  file is put in only while the name is free, so a file that arrives first stays and the paste
  says it already exists. The confirmation the page asks for is not tied to a version: what is
  replaced is the file there when Grove holds it. Grove's hold reads the file and keeps it from
  being written, moved or deleted, so another program that has the old file open for writing, or
  without sharing deletion (some readers do), makes the replacement fail, and nothing changes.
- **Renames and moves to the trash never replace.** The file or folder moved is opened once, at
  the start, and held until it is moved through that handle: no other program can move or
  delete it meanwhile, so the entry moved is the one Grove checked. A file that arrives at the new
  name, or at the trash name, after Grove checked that it was free makes the move fail, and both
  files stay.
  A rename that only changes the case of a name goes the same way: Windows lets an entry take
  its own name in another case, and a distinct file at that name (in a case-sensitive folder)
  makes the rename fail. A new file Grove was not asked to replace, and a new folder, are put in
  only while the name is free; a folder another program made there first is "already exists".
  Where the file system cannot rename without replacing at all, these fail; Grove has no fallback
  on Windows.
- **Deleting for good** (the "Permanently delete" setting) opens the file or folder chosen in one
  open, whatever it is, for its removal, and holds each folder from when Grove opens it until it
  is removed: no other program can move it or delete it meanwhile. A folder is listed and emptied
  through a second handle on that same folder (opened from the first, never by name), and then
  removed through the first handle; neither is ever opened by its name again. Each entry inside
  is listed with its identity and checked, once opened, to be the entry listed before anything is
  done to it: one put at a listed name after the listing (a folder moved out and another moved
  in) makes the delete fail, and is left as it is. Each file is removed through the handle it was
  opened with; a link or junction is removed itself. The entry is opened for deletion and its
  attributes only, so a file another program has open without sharing deletion makes the delete
  fail, and nothing more is asked of a file than its removal needs.
- **Temporary files** (`.<name>.<process>.<time>.<PC>.grove-tmp`) carry a tag for this PC, made
  from its Windows installation's id (`MachineGuid`) and its computer name. When a vault opens,
  Grove removes only temporary files with this PC's tag left by a Grove that is no longer
  running, each only while it is still the file the walk listed. One from another PC sharing the
  vault, one named by an earlier build, and any whose PC cannot be told (the id cannot be read)
  are left alone; so are a renamed PC's own earlier ones. A Linux Grove sharing the vault never
  takes a temporary file named this way for its own, nor does a Windows Grove take a Linux one.
  Temporary files named by Windows builds before this tag (`.<name>.<8 hex digits>.<process>.<time>.grove-tmp`)
  can match what a Linux Grove's cleanup looks for: a Linux Grove sharing the vault may remove
  such a leftover when no process with that number runs on the Linux PC. Two PCs made from one
  copied Windows image keep the same id; if they also share a computer name, they cannot be told
  apart. Asides named by earlier Windows builds are no longer recognised: the next open logs them
  and leaves them for the user to rename back if their note is missing.
- **Conflicted copies** keep the note's extension, so they show in the file list and in search
  like any note (`Note (conflicted copy 2026-12-11 0930).md`). Each one a save, restore or
  property edit makes is listed at once and announced to every window, while it is still the file
  Grove kept at that name (checked by its identity, after it is listed); one moved or replaced
  before that check is not announced under the old name, and the file watcher reports what
  happened to it. One moved in the moment between that check and the announcement can still be
  announced under its old name, until the watcher's report. A copy an attachment replacement keeps
  is announced by that paste itself. No automatic cleanup of
  Grove's removes them; they are ordinary notes, to move or delete as any other. Each property
  edit retry, save and recovery that keeps a version adds one, so several can gather next to a
  busy note. Up to 50 can share one minute's name; after that the version stays at its hidden
  `.grove-aside` name, which the save names (see above), for the next vault open.
- **Cloud files (OneDrive and other providers).** Where Grove opens a file or folder without
  following links (restores, recovery, history, holding a note, and every folder above a note it
  changes), a cloud file or folder is used only when all of it is on this PC; one not yet
  downloaded, and any other kind of reparse point, is refused rather than followed. Opening a note
  in the editor downloads that note, but not necessarily its folder: in a OneDrive folder that is
  only partly on this PC, saving, renaming or deleting a note there can fail until the folder is
  made available offline ("Always keep on this device"). Not tried on Windows yet.
- **File recovery's own folder** (in Grove's settings folder, outside the vault) is written the
  way notes are: each snapshot and record goes into a temporary file Grove holds from its
  creation until it is in place through its handle, a snapshot only under a number nothing has.
  While File recovery works, every folder from the drive down to the one it works in is held, so
  none can be moved or deleted by another program (one that holds such a folder open with delete
  access makes File recovery fail).
  - *Restores.* When a restore stores the version it is about to replace, that snapshot (the
    newest one, when it already holds that text, or a new one) stays protected until the restore
    has finished with the version it set aside: the snapshot is held (no other program can write
    to it, move it or delete it), so is every folder from the drive down to it, and File
    recovery's own pruning and expiry, on any thread, leave it even past the size budget. While
    that lasts, moving that note's history or clearing File recovery fails rather than wait. A
    restore lets the version it set aside go only when it is the version it expected, or when it
    stored that version itself, under that protection. A version the editor holds but that was
    not the one expected is stored again first (a copy stored earlier may be gone): if that
    fails, the restore still goes ahead and that version is kept as a conflicted copy. A restore
    that fails because another file took the note's name keeps the version it set aside as a
    conflicted copy unless it stored it. The restored file stays held until the version set
    aside is dealt with.
  - *Pending versions and their headers.* A pending version keeps its capture and due times in a
    header at the start of its own file, `pending.frame`, a name only this format uses. Earlier
    builds wrote text alone to `pending.snap`. That file is never read as a header, even when its
    text looks like one. The header also holds the length and a checksum of the
    text that follows, and goes in with the text in one step. A version is judged by age only
    when its header is whole and the text after it has that length and checksum. Nothing beside
    the file is consulted, so nothing beside it can go stale or name another version, and no
    timing between writes matters. The claim is about bytes and nothing more: whatever holds
    exactly these bytes holds this capture's text and times. A copy of the file, or the file put
    back or rewritten back to them, is that capture again and expires as it would have. Text
    written there without the header (by another program, or a rewrite of any kind) is unproven.
    So is a file with a damaged header, and every earlier build's `pending.snap`. The checksum is
    not cryptographic, so a file built to match it can pass. One test decides whether a version
    can be published, everywhere File recovery finds one: its header proves it, and its text is
    UTF-8 within 1 MiB. A version that fails it is never removed or given an old number. That
    includes a file too large to read. Its file is moved, whole and byte for byte, to
    `{number}.damaged` in the note's history folder, numbered from the time it is first found, and
    the log says so. Because it is moved and not copied, a retry finds nothing to move again. A
    read that fails is not a reason: the file stays where it is for the next pass. A damaged file
    is never a snapshot. It is not listed, previewed or restored, so its bytes never reach a note,
    and nothing removes it automatically. Getting it back is by hand, as described under *Finding
    a note's history by hand*. An earlier build's `pending.snap` is plain note text and is kept as
    a snapshot when it is text within the note limit. Otherwise it too becomes a damaged file. The `pending.of`,
    `pending.at` and `pending.due` records of earlier builds are no longer read. Such a record
    another program holds open is logged and left, and nothing waits on it.
  - *Histories copied between Windows and Linux.* Linux builds never read `pending.frame` as text.
    A history copied over from Windows, or merged into one on Linux, has its `pending.frame`
    taken in as a numbered snapshot of its text under the capture its header proves. The header
    is never part of that snapshot. A Windows pending version that was set aside
    (`.pending.frame.old….tmp`) is taken in the same way. A Linux save never sweeps one away. Each
    file is first renamed to a name of the Linux process, never over another file. A file put at
    the old name meanwhile stays for a later pass. A file the import stops on, a read that fails
    included, stays under that name for the next pass to take in. An existing snapshot counts as
    the copy only when it is numbered at or after the capture and holds exactly those bytes, so a
    copy never expires sooner than the capture would have. The folder is flushed to disk. The
    claimed file is then never removed: no check Linux can make proves that the snapshot and the
    claim stay as read until a removal. It is moved whole to a kept file, `{capture}.kept`, of the
    history it was taken into (*Files kept apart*). A filesystem that refuses to flush a folder
    does not stop this. Another name the same file has elsewhere (a hard-linked backup) changes
    nothing: it is taken in like any other.
    An earlier Windows build's raw set-aside version has no capture time,
    so its own file is moved to a fresh snapshot numbered from when it is found. It is never
    matched to an older snapshot, and a retry has nothing left to publish twice. When its file is
    already one of the history's snapshots, it goes to a kept file instead. New snapshots
    never replace a file. A file that fails the test above is moved whole to a damaged file, as
    Windows keeps one. A merge moves damaged files with the history.
  - *Merging on Linux.* A merge on Linux moves each snapshot into the new history, to its number
    or the next free one. It never copies a snapshot and then removes it, so a file rewritten or
    replaced while the merge runs is never lost. As on main, a snapshot the new history already
    holds byte for byte under the same number is not listed twice. On main it was removed. Here it
    is kept whole as a kept file instead, outside the list and the budget.
    As on main, the incoming pending version takes the new history's pending slot with its own
    capture and due times, so it is listed, and the note's clock set, when main would list it: at
    its due time, or replaced by the next save within the interval. A version and its times are
    separate files, and no move takes them in together, so each pending version is first renamed
    in one step to `pending.claim.kept` in its own folder, where nothing else writes and nothing
    removes it. It is tied to its times only when the version and both its time records are still
    the files read before the rename, with the same bytes; a record that is there but cannot be
    read breaks the tie. A sync program that replaced them in between, or rewrote them in place,
    breaks it too. An incoming version whose tie is broken, or which has no capture time, is not
    listed: it is renamed to a numbered kept file at once, outside the list and the budget, and
    the new history's slot is left as it is. So it is never expired early, never pushes dated
    history out, and no later pass can date it by those records.
    The new history's own pending version leaves the slot first. Main kept it as a snapshot
    unless the newest snapshot held its text, however old that snapshot was. Here it is moved
    whole to a snapshot under its capture unless it holds the incoming text (main kept that text
    with the incoming times) or a snapshot numbered from its capture on already holds it byte for
    byte; such a copy stays a kept file. A newest snapshot that holds its text but is older is
    renamed up to its capture first, as promotion does, so the text takes one place in the
    budget, as on main. So a fresh version whose text only an older snapshot holds is still
    listed, and expiry of that older snapshot does not unlist its text. One whose tie is broken
    is kept whole at once, as above.
    Then the incoming version goes into the slot, which is never written over. When a pending
    version is there by then (another program put it there), the slot is left as it is and the
    merge fails. Otherwise a marker, `pending.merge`, goes into the new history's folder first,
    and stays until the slot holds a version and times known to belong together. The slot's time
    records are retired, each only while it is the file read, and the incoming times go in, never
    over another file: the bytes read when the version was tied, never read again, so a record
    rewritten after the check never dates it. A time it lacked stays absent. The version goes in
    last, never over another file. Then the version and its times are checked to be the very
    files put there, still holding the bytes that were tied to the version; a time record another
    program put in the slot meanwhile, or rewrote in place, with no version of its own, breaks
    that, and the incoming version is kept whole as a numbered kept file.
    When any step fails, a pending version found in the slot by then, which may stand beside the
    incoming times or without its own, is kept whole as a numbered kept file; with none, the
    incoming times placed are retired; when whether the slot holds a version cannot be told, it
    stays marked. The merge reports the error, and the marker goes only once that is done. While
    the marker is there (a stop part way, or a cleanup that failed), or whether it is there cannot
    be told (a lookup that fails), nothing dates, expires or evicts a version in that slot, and a
    save neither clears nor replaces it: the save is written as a snapshot of its own. A save
    whose recovery of the slot, or whose keeping of a version, fails holds the slot back the same
    way, whatever it finds when it looks again. The next
    maintenance pass or save that can tell keeps the version whole as a numbered kept file,
    whatever its times say, and only then removes the marker. Retiring the time records beside a
    version kept that way is best effort: one that cannot be looked up then stays, beside an empty
    slot. With surely no version, each time record must be retired, or surely absent, before the
    marker goes. A time record another program changes after the marker is gone is beyond what a
    merge can see, as for any pending version.
    When a move fails, each claim still there is kept whole as a numbered kept file before
    the merge reports the error. It never goes back to the pending slot, because its records may
    have been rewritten since they were checked. A claim found later was left by a stop part way,
    and whether it was tied did not survive the stop. So the next maintenance pass keeps it whole
    as a numbered kept file, and a merge carries it as one; neither ever puts it back beside
    records. A claim that cannot be moved (a filesystem without a no-replace rename) is logged
    with its path and stays. Promotion of a pending version in the slot beside it goes on.
    The only files a merge removes are the time records (`clock`, `pending.at`, `pending.due`),
    which hold no note text. Each goes only while it is still the file read, and the pending times
    only once the pending version has left the old folder, except the slot's own times that an
    incoming version replaces when it takes the slot. Before such a removal, Linux first
    renames the record in one step to a kept name and checks the renamed file, so it never removes
    a file put there after the check. One that is not the file judged goes back, or stays as a
    kept file when its name was taken meanwhile; the log gives its path. A symlink or any other
    entry that is not a file or folder is left in the old folder, and so is a file that arrives
    after the listing, or one put at a name just moved. The old folder is then kept. A kept or
    damaged file, or a claim, that appears in the old folder while the merge runs is carried in
    by one more pass. A merge logs each file, folder and record it fails to move, with its path
    where the system gives the folder's path, or the bare name otherwise. It also says so when
    the old folder cannot be listed again for that pass. What it leaves on purpose (a symlink or
    other entry, or a file that arrived later and is not a kept, damaged or claimed file) is not
    logged. Getting what is left back
    may mean opening the old note's history folder. That folder's own
    maintenance later takes in any Windows files there.
    A snapshot, pending version, damaged or kept file moved into the new history is flushed in
    both folders. A flush that fails after the move is made is logged with where the file now is;
    it does not count as a failed move. A whole subfolder the new history lacks is moved with a plain rename, not
    flushed, as on main. A filesystem without an atomic rename that never replaces (some network
    filesystems) cannot retire the old name without risking a file put at it, or at a kept name,
    in between. There the merge moves no such file: each stays under its name in the old folder,
    whole, and the log gives its path. A Windows file is not taken in there for the same reason.
    Removing a time record needs the same rename, so records stay too. Earlier rounds could leave
    one file under two names (a move stopped after its link). The next move of that file finds
    the new name and keeps the old one as a kept file, without publishing it twice. A file or
    subfolder that fails is logged and the rest go on.
    A Linux pending version's capture time is read from `pending.at`. Only a capture record that
    is absent (an earlier build's version with a due time alone) is worked out from the due time.
    A version with no capture time that can be used has none beside it, or one that cannot be
    read, or one that holds no number. Nothing dates it, so no record ever expires it. The next
    maintenance pass with recording on keeps it whole as a kept file (*Files kept apart*), and so
    does the next save of that note, before it would replace or clear it. It is never cleared as
    a copy of a snapshot, and never numbered from now ahead of dated history. On main it stayed
    pending, counted as the oldest entry, until a save replaced it. Until it is kept, it stays
    apart from the budget like the files below, so no cap removes it, even with recording off. A
    version with a capture time but no due time, or a due time that holds no number, is left
    pending at maintenance, as on main: it is not published, and the note's recording clock
    stays. A save keeps it whole as a kept file first, rather than replacing or clearing it, and
    is timed by the clock as on main. One whose due time cannot be read at all is kept whole at
    the next maintenance pass. When the version cannot be kept whole (a filesystem without a
    no-replace rename), it stays in the slot, untouched, and each save of that note is published
    as a snapshot of its own at once, due or not, so recording goes on. Promotion publishes a
    dated version unless a snapshot numbered from its capture on already holds its text; an
    older snapshot with the same text does not stand in, because it expires first. On main the
    newest snapshot stood in, however old it was. When that older snapshot is the newest one, it
    is renamed up to the capture's number (or the next free one) instead of copied, so the text
    takes one place in the budget, as on main, and a second copy never pushes other text out.
    Whether a snapshot from the capture on holds the text, and whether the newest one does, come
    from one scan that looks up and reads each snapshot it needs. When one cannot be looked up or
    read, before that rename or just after it (the number it moved to is checked directly), the
    pending version is kept whole as a numbered kept file, outside the list and the budget, rather
    than listed a second time, and the clock stays; a merge keeps the new history's displaced
    version whole the same way. The note's recording clock is set only when the newest snapshot
    surely holds other text, as on main, so a version kept for retention never delays the next
    save. A save that writes a Linux pending version
    first writes and syncs the text, its due time and its capture time as temporary files, and
    only then renames them into place, so a failed write of any of the three (a full disk, say)
    leaves the version before it in the slot with its own two times. On main only a failed text
    write did that: a failed time write came after the new text was in place, so main left the
    new text with the earlier due time, or with the new due time and the earlier capture.
    Temporary files a failed write leaves are removed where possible; the next save of that note
    tries again to list and remove any left, and goes on if it cannot. No time record is removed
    first. Whether the slot holds a pending version is looked up once, and a slot that cannot be
    told is never taken for an empty one: the save is then a snapshot of its own, and the slot is
    left as it is. Into an empty slot the times are renamed before the text, so old times never
    date the new text. Over a pending version the text goes first, then the due time, then the capture
    time, which is main's order, so a rename that fails (some filesystems need space for one) or
    a stop leaves what main leaves at that point: before the first rename, the earlier version
    with both its times; after the text, the new text with both earlier times; after the due
    time, the new text and due time with the earlier capture. Earlier times may come from before
    the current interval, left by a merge or a changed interval. A note whose
    promotion fails is logged, and the rest of the pass goes on. On Linux that note's pending
    version, and that of every note in a folder whose kind cannot be told, is left out of the
    pass's budget, neither counted nor evicted, so a pending version still beside a copy of
    itself never pushes other text out, and the next pass settles it. Their snapshots still
    count, and files kept apart beside them are still logged, so a version that can never be
    kept whole never lets that note's snapshots grow past the budget. In every Linux budget
    walk, also with recording off or before a restore, a dated pending version that a snapshot
    from its capture on, or the newest snapshot, already holds takes no place of its own, since
    promoting it adds no entry; one that cannot be compared is not counted either. For an
    older pending version with only a due time, its capture is taken as promotion takes it (the
    due time less the interval), while the budget still removes it before any snapshot, as
    before this port. Its times are read once per walk; one that cannot be read leaves it apart.
    None of this stops a listing, a maintenance pass or a merge: a file the import cannot handle is
    logged and left. Linux pending versions are text in `pending.snap`. A Windows build keeps those
    as snapshots when they are text, otherwise as damaged files.
  - *Recording.* A save's recording holds the note's pending version from before it decides
    anything until it is replaced or removed through that hold. A held version that fails the test
    above, however large, is moved to a damaged file first, and the recording goes on. One whose
    read fails is renamed, unread, to a set-aside name (`.pending.frame.old….tmp`). Every
    sweep tries that file again, and the recording goes on. One that cannot be held at all
    (another program has it open without sharing) is left as it is, and so is one that cannot be
    moved to its damaged or set-aside name. That recording's version is then published as a
    snapshot at once. When the
    newest snapshot already holds the text, that snapshot stays held until
    the pending version is gone. A new pending version, header and text in one file, replaces
    exactly the one held, or goes in only while there is none. The old one waits at a temporary
    name of its own until the new one is in, and goes back if it cannot go in. The remembered
    total is adjusted as soon as a version is removed. It is let go when the old version cannot
    be removed from its temporary name, or when a version is kept as found.
  - *Leftovers.* After a crash, a leftover whose header proves its capture gives its text,
    without the header, to a snapshot under that capture. A snapshot from then on that already
    holds the text stands in, so a pass after one that could not remove the leftover makes no
    second copy. The leftover is removed only once that snapshot is in. A leftover with a damaged
    header is moved whole to a damaged file. A raw one from an earlier build is moved whole to a
    numbered snapshot when it is text within the limit, otherwise to a damaged file. Either way
    the number is from the time it is found (its file time may be a sync program's). That happens at the next recording, restore
    or rename of that note's history, and at every listing or maintenance pass. It covers this
    process's own leftovers and those of a process that is gone, whatever PC tag they carry. One
    owned by another running process here, or one that cannot be held or moved, stays where it
    is. It is logged with its size on every pass. Nothing removes it, and File recovery does not
    list it: getting it back is by hand. Recovered snapshots
    count toward the size budget like any other, so the budget can remove them before the
    retention is up. The sweep removes other temporary files only under the names File recovery
    stages.
  - *Promotion and expiry.* Promotion holds the pending version before it reads anything. It
    publishes the version under the capture its header proves, or removes it when the header
    proves it is past the retention. One that fails the test above, however large, is moved to a
    damaged file (while recording is off it waits). A snapshot from the capture on that already
    holds the text stands in for the copy, so a promotion stopped after its copy and run again
    makes no second one. One that passes, but is larger than this vault's own size limit, is never
    published; it waits. That is not a promise to keep it: retention and the budget still remove
    it, as any proven capture.
    Expiry reads the age from the header through an open that shares everything. It then holds
    the version only while it is the one listed, and removes it only when its whole header still
    proves it and it passes the test above. One that fails the test is moved to a damaged file,
    never removed. One whose read fails is left for a later pass. Neither expiry nor promotion removes a pending version on a drive whose change
    times File recovery cannot use (FAT32, exFAT, some network shares): there nothing is removed
    automatically, and an expired one simply waits. An expired numbered snapshot is removed only through a hold that keeps writers out, and only while its version
    mark (its change time) is the one the listing gave. That catches a snapshot rewritten in a
    later tick of the drive's clock, even with its last-written time put back. It cannot catch a
    rewrite within the same tick. Whatever stops a removal (a change, the file gone or busy, an
    error from the hold, or the removal itself failing) leaves that file for the rest of the
    maintenance call, recorded before any error goes up. It is tracked by its name and by the file's
    identity, so moving it to another number does not get it judged again: neither the second
    expiry pruning runs nor the budget removes it then. The next maintenance call judges it
    afresh, by the number in its name. A version or snapshot another program has open is left for
    a later pass. A note or folder whose expiry or promotion fails is logged and left, and the
    rest of the pass goes on. Sizes are read through attribute-only opens, which no sharing
    refuses. Should a drive's listing and its open files report different change times for the
    same untouched file, that file is never removed automatically, and the history can stay over
    its budget.
  - *Moving a note's history* after a rename moves the folder through a handle held from when it
    was found, or, when the new name already has a history, merges it file by file: each file is
    held while it is read and merged, and removed through that hold only once every file is done,
    while the copy in the new history that keeps its bytes (the matching file, or the snapshot
    just written) is held too, so neither can be replaced or removed in between; a file whose copy
    cannot be held is left. Files are compared and copied byte for byte. Snapshots whose number
    the new history does not have move first, keeping their numbers; colliding ones then take the
    next free numbers. The pending version merged is the one the old folder's listing saw (one
    that arrived since stays there). Its header moves with it, so its times do. Each version its
    header does not prove is first moved to a damaged file of the new history. With none
    left at the new name, the old folder's moves in only while the name is free. With the same
    text, the later of the two captures is kept. With another version there, that one is kept as
    a snapshot under its capture first, then replaced by the old folder's, byte for byte. A
    snapshot from that capture on that already holds its text stands in for the copy, whatever
    its number, so a merge that stopped part way and runs again makes one copy, or makes it again
    if it was removed meanwhile. A snapshot the merge already holds, because the same snapshot
    came from the old folder, is checked through that hold, so it is not copied a second time.
    Each merged folder, nested ones included, is swept first. An earlier build's raw
    `pending.snap` there is kept as a snapshot and moves with the rest, never staying under the old
    name. Damaged files move too, under their number or the next free one. A pending version on
    either side that fails the test above, however large, is moved to a damaged file of the new
    history, and the other side merges as if alone. One whose read fails is set aside, unread, in
    the new history, and that history's sweep tries it again. The old folder's earlier-build records are
    removed only after its pending version is gone, so a merge that stops part way can run again.
    The old folder is removed only once empty, so a file put there meanwhile, or one that is not
    File recovery's, stays with it.
  - *Pruning* counts each file's size through an open checked to be the file listed, and its
    change time from the listing. It goes through the oldest first, and removes each one it
    chooses only through a hold that keeps writers out. The file must still be the one counted,
    with the size and version mark counted. A pending version also needs a whole header with
    the capture it was sorted by, and must pass the test above. One that fails the test leaves the
    budget by moving to a damaged file, never by removal. A pending version is read whole for its
    place in the budget. One whose header and text do not prove it (a header that reads but text
    that does not), or one larger than any File recovery writes, is kept apart from the budget
    from the start, like the files below. A size that cannot be read is logged and left
    uncounted, never a reason to stop, and the next pass counts again. A merge whose new
    history's pending version cannot be held leaves the old folder's version in the old folder. One it has to leave stays counted, and the next one is
    tried instead. That covers a protected, busy, changed or unproven file, and one expiry left as
    changed earlier in the same call. A pending version it has to leave, however, is taken out of
    the total, so it never makes pruning remove a snapshot in its place. Files kept apart from the snapshots are left out of the
    budget altogether, on Windows and Linux. That means damaged files, set-aside versions not yet
    taken back, an earlier build's raw `pending.snap` not yet moved, kept files, and on Linux a
    Windows version not yet taken in, a merge's claim, or a pending version with no capture time that can be read. Linux reads their sizes without opening them, so one Grove
    may not read stops nothing. They never push snapshots out, and nothing removes them. Their count
    and space are logged, with the history folder, on every maintenance that finds any, so their
    growth is visible. Removing them is up to you (*Files kept apart*). On a drive whose change times File recovery
    cannot use, nothing is ever removed this way, and the history grows past its budget. The total it remembers is let go
    before maintenance, a restore's snapshot, a rename's merge or a recovery changes anything, and
    kept only when the pruning walk counted every entry it listed and made every removal it
    chose; otherwise the next pass counts again.
  - Its temporary files carry this PC's tag and process, and only this PC's whose process is gone
    are cleaned up. Clearing File recovery removes everything below its folder, each entry checked
    to be the one listed. Still by name: its `clock`, which is replaced and removed by name, and
    the earlier builds' records, which go with their pending version.
  - *Files kept apart* (damaged files, set-aside versions and kept files) have no limit of their
    own. A damaged or set-aside file is the whole file of a version that failed the test above or
    could not be read, so there is one per failure, as large as that file. A kept file,
    `{number}.kept`, is a file File recovery could not prove safe to remove. On Linux that means a
    Windows version taken in, whose text is then also a snapshot. It also means a snapshot both
    histories of a merge held, the old name of a move stopped part way, or a file found at a time
    record's name while that record was being retired. It also means a pending version nothing
    dates, or one whose times a merge could not tie to it, or a merge's claim that a stop left. A
    claim, `pending.claim.kept`, counts as one until a Linux pass renames it to a numbered kept
    file. A Windows build leaves a claim where it is. A merge carries kept files along, as it
    does damaged ones, and logs the path of each one it moves, on Windows and Linux. File
    recovery never removes one. Nothing bounds their growth. Every Windows version taken in on
    Linux leaves one, about the size of the note, so a vault synced between Windows and Linux
    gains one each time a Windows pending version reaches Linux, until you delete them. They take
    no part in the budget, so they never push snapshots out, but they do take disk space. Their
    number and space are logged on every maintenance pass. When they take more than the history's
    own size limit, each pass also logs a warning. To manage them, find them as described next, take out any text
    you want, and delete them. A set-aside version that the next pass would take in again should
    be left until it has been.
  - *Finding a note's history by hand.* Grove's settings folder is
    `%APPDATA%\com.benaghca.grove` on Windows, and `$XDG_CONFIG_HOME/com.benaghca.grove` (usually
    `~/.config/com.benaghca.grove`) on Linux. File recovery keeps each vault's history in its
    `file-recovery` folder, under a folder named for the vault. That name is the vault folder's
    own name, with every character other than a letter, a digit, `-` or `_` as `_`, cut to 40
    characters, then `-` and 16 hex digits. With several vaults of one name, the right one holds
    the vault's notes' names below `notes`. Below that, `notes` mirrors the vault: each folder and
    note keeps its own name, except that a name starting with `~` or `.` gets a `~` in front. A
    note's history folder is named after the note itself, `.md` included. It holds:
    - its snapshots, `{number}.snap`, each the note's whole text, where the number is milliseconds
      since 1970;
    - `pending.frame` (Windows) or `pending.snap` (Linux) for the version waiting to be published;
    - any damaged files, `{number}.damaged`, kept files, `{number}.kept`, and set-aside versions,
      `.pending.….tmp`.

    The log names each damaged or kept file as it is made, with its full path when the system
    gives the folder's path and with the bare file name otherwise. Maintenance logs their total.
    A kept file holds what was found, as found. That may be a note's text, a Windows version with
    its header, or a time record (a number alone), so read it the same way as a damaged file. To
    take the text out of one, open a copy in an editor that keeps bytes as they are:
    - if it starts with a NUL byte and `grove-pending 1 `, it has a header. The header is that
      first line, up to and including the first newline, and the text is everything after it.
      The fields are `grove-pending`, the version `1`, the capture time, the due time, the
      length and the checksum. The length, right after the due time, is the text's length in
      bytes, and it may itself be damaged.
    - if its first line looks like that header but its first bytes do not match (a damaged
      prefix), look at the start in a hex editor. A header is at most 128 bytes and ends at the
      first newline byte (`0A`). If those bytes are a header's, the text is everything after that
      newline. Check that no stray NUL byte or header fragment is left at the start of what you
      keep.
    - otherwise the whole file is the text.

    Save what you take out as a note, then remove the damaged or kept file. It is never removed
    for you. A kept file that holds a Windows version's header has had its text published as a
    snapshot too, unless something changed that snapshot since, so check the note's history first.
  - *Names starting with `~`.* A note whose name starts with `~` has its history kept under the
    encoded name File recovery reads (`~~A.md` for `~A.md`). One an earlier Windows build wrote
    under the raw name is moved there the next time that note's history is read, written or moved,
    but only when no part of the note's path starts with `~~` or `~.` (such a raw name cannot be
    told from another note's encoded one): a raw history with such a part anywhere in its path is
    left. Listing File recovery first moves every raw history it can into its encoded name.
    Snapshots whose number the encoded one lacks keep their numbers; shared ones take new numbers.
    A snapshot under a name that is not its number's own (`01000.snap`, which a merge keeps) is
    renamed to `1000.snap`, or to the next free number when that is taken. Listing then shows
    only encoded histories, and only snapshots under the name a read opens, so each listed number
    reads the version listed. The renaming happens in the walk that lists the rows, not in a
    walk of its own. One that could not be renamed (busy) stays on disk, unlisted,
    until it can be. A
    raw history that could not be moved (a file in it busy) is not listed until it can be; one
    with a part starting with `~~` or `~.` cannot be told from an encoded one, and lists under
    the name its parts decode to. Reading a snapshot tries the same move first, and reads the
    encoded snapshot even when the move cannot finish.
- **Settings files** (`.grove` and new `.obsidian` files) are staged the same way: a temporary
  file created only while its name is free, held, and put in or removed through its handle, so a
  temporary file Grove did not make is never removed. A `.grove` settings file is Grove's own and
  is replaced by whatever Grove writes, as on Linux. Before a write to an `.obsidian` file, only
  this PC's dead temporary files for that file are removed, each only while it is the file listed.
- **Drives and shares without file ids.** Grove tells files and folders apart on Windows by their
  file ids: the 128-bit id where the file system gives one, otherwise the 64-bit index, but never
  on ReFS (whose ids do not fit 64 bits) or a volume whose file system cannot be named. Two ids are
  only ever compared in the same width. Two kinds of id are needed. The id of an open file or
  folder is needed by every change (each holds its folders and checks them by id): where a drive
  or network share reports none, or only a placeholder (0 or all ones), saving, restoring,
  editing properties of, creating, renaming, moving or deleting anything in the vault fails, and
  so does File recovery. The ids a folder listing gives are needed by deleting a folder for good,
  the cleanup and recovery when the vault opens, and File recovery's maintenance and merges; a
  share that gives ids for open files but cannot list with them still saves and creates, and
  fails only those. Grove stops at the first file or folder whose id it needs and cannot get, and
  the error says so; it does not undo what it finished before (a folder made for a move, entries
  already deleted from a folder deleted for good). The vault-open cleanup writes the error to the
  log and the vault opens anyway. NTFS and ReFS report ids; FAT32, exFAT and some network shares
  may not, and which do has not been tried.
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
- **Export to PDF** uses the browser's own print dialog (`window.print()`); the "Print to File"
  setup that offers `<note name>.pdf` in Documents is Linux-only.
- **Create vault**: the new folder's parent, the folder made, and the vault opened are each
  resolved to the plain `C:\…` or `\\server\share\…` form wherever that names the same place. A
  path of 248 characters or more keeps the `\\?\` form, which its parent may not need, so the
  check that the folder was made in the parent checked converts the made folder's parent on its own.
- File names Windows cannot hold are refused when you create or rename: a trailing dot or
  space, `* ? " < > |`, and device names such as `CON`, `NUL`, `COM1`. Renaming a note to the
  same name in another case (`note` to `Note`) works.
