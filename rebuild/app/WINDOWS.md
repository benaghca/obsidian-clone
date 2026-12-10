# Building Grove on Windows

Grove builds for 64-bit Windows (x86_64-pc-windows-msvc) and runs in WebView2.

## What you need

- **Rust**, stable 1.88 or newer, from <https://rustup.rs> (the default `x86_64-pc-windows-msvc`
  toolchain).
- **Visual Studio Build Tools** with the **"Desktop development with C++"** workload (the MSVC
  linker and the Windows SDK). rustup offers to install it.
- **Node.js** 22 LTS (or 20.10 or newer), with npm.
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
test still passes. Linking, the icon and version resource, the installers, the Rust tests on
Windows and the app itself in WebView2 have not been run. See `rebuild/NOTES_S1208_SF.md` for the
full list.

## Known differences on Windows

- **Settings in `.obsidian`**: Windows cannot swap two files in one step, so Grove does not
  replace an existing `.obsidian` settings file (Obsidian could lose a change it makes at the
  same moment). Such a setting applies in Grove and is kept in Grove; Grove says so once. Grove's
  own settings (`.grove`) save as usual.
- **Notes save** by moving the old note aside, checking it, and putting the new one in place
  (the same steps Grove takes on a network drive on Linux). If Grove stops in between, the note
  is put back the next time the vault is opened.
- **Restoring a File recovery snapshot over a note that exists** is refused on Windows (it needs
  the same one-step swap). Copy the text from the snapshot view instead.
- **PDFs**: the built-in viewer needs a main-window guard Grove has only for WebKitGTK (Linux),
  so on Windows a PDF shows Grove's "viewer unavailable" fallback instead. Embedded web pages
  work as on Linux.
- Spellcheck uses WebView2's own; Linux-only graphics settings (frame pacing, vblank) do nothing.
- File names Windows cannot hold are refused when you create or rename: a trailing dot or
  space, `* ? " < > |`, and device names such as `CON`, `NUL`, `COM1`. Renaming a note to the
  same name in another case (`note` to `Note`) works.
