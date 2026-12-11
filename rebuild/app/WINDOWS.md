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
  only while the path is still free (the steps Grove takes on a network drive on Linux). What
  that does and does not promise:
  - Another program's version is never replaced unseen: one saved just before Grove's save
    comes back to the editor to merge, or is kept as a conflicted copy.
  - For a moment the note's path is empty. A program that opens the note in that moment (a sync
    client, a backup) finds no file.
  - If Grove stops in between, the old note stays at a hidden `.grove-aside` name next to it, and
    the next time this PC's Grove opens the vault it puts the note back. An aside from another
    PC, or from a Grove still running, is left alone; one Grove cannot move back (a file is now
    at the note's path, or the move fails) stays as a conflicted copy or as the aside. The new
    text of the save that was cut short is lost; the editor still holds it.
  - A note another program holds open without letting it be moved (some sync clients and
    virus scanners do) cannot be set aside: that save fails and says so, and the note stays as
    it was. A read-only note saves, but its old copy cannot be removed and stays at its aside
    name; the next vault open keeps it as a conflicted copy. Neither case has been tried on
    Windows yet.
  - Windows cannot flush a folder's entries, so the renames are as durable as NTFS's journal
    makes them. A power cut right after a save can lose that save, not older text.
- **Restoring a File recovery snapshot over a note that exists** takes the same steps: the note
  is moved aside and checked, and the snapshot goes in only while the path is free. A version
  saved meanwhile by another program is stored in File recovery first, or put back; one created
  at the path in that moment stays, and the restore reports a conflict.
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
