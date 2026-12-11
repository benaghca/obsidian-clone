# S1208 SI notes: a Browse button wherever a vault folder path is typed

Branch rebuild/s1208-si from local main c4f2f6d. Brief: S1208_SI_TASK.md.

## Where Browse appears

These are every place a vault folder path was typed by hand:

| Place | Before | Now |
| --- | --- | --- |
| Vault switcher → Manage vaults... → **Open another vault...** | The instant path prompt, typed only. | The same prompt with **Browse** beside the path. |
| Vault switcher → Manage vaults... → **Create new vault...** | The instant path prompt, typed only. | The same prompt with **Browse** (it picks *where* the vault goes). |
| **First launch** (no last vault) | A bare `window.prompt("Vault folder to open", <suggested path>)`, WebKit's own script dialog. | The app's instant path prompt, starting from the same suggested path, with **Browse**. |

Nothing else asks for a vault folder:
- Settings' "Attachment folder path" is a folder inside the vault, not a vault.
- Recent vaults in the switcher are clicked, not typed.

## What changed

- **`src/shell/folderPrompt.ts` (new).** One vault-folder prompt, used by all three places.
  - It is the shared instant prompt (`openPrompt`), with a real `<button>` "Browse" beside the input.
  - Typing and Enter work exactly as before: the typed path is the one row, and Enter runs it.
  - **Browse** calls `api.pickFolder(title, start)`.
    - A picked folder fills the path field (and its row) and puts the focus back in the field, so
      Enter confirms it. Nothing opens until Enter.
    - Cancel (null) changes nothing.
    - An error (no chooser on this system) shows a notice: "Could not open the folder chooser.
      Type the folder path instead." The prompt and the path stay.
    - An answer that arrives after the prompt was closed is ignored.
  - **Open:** the picked folder is the path.
  - **Create:** the picked folder is the place the new vault goes.
    - The path becomes `<folder>/` (or `<folder>\` for a Windows path), so the name can be typed.
    - A name typed before Browse (no slash in it) is kept after the folder:
      `Fresh SI` + pick `/tmp/x` gives `/tmp/x/Fresh SI`.
    - `create_vault` still refuses an existing folder, as before. To use an empty folder made in
      the chooser, use Open instead.
  - **Where the chooser starts:** for the switcher, the folder the current vault sits in
    (`parentFolder`). The first launch has no vault yet, so it gives no start folder.
- **`src/shell/prompt.ts`.** `PromptOptions` gains three optional fields. Every other prompt is
  unchanged.
  - `query`: the starting text.
  - `accessory`: a control beside the input. The container gets `has-accessory`, a flex row: input,
    clear button, then the control. Escape on the control closes the prompt.
  - `onDismiss`: closed without a choice.
  - Also new: `isModalOpen()`.
- **`src/styles/prompt.css`.** The `has-accessory` row and `.prompt-browse-button`: theme
  variables, a focus ring, and no transition or animation.
- **`src/vault.ts`.** `open(reuse, askFolder)`: the first-launch question is a parameter.
  - The default is still `window.prompt` (unit tests and anything else keep it).
  - `main.ts` passes `askFirstVault` (the folder prompt).
  - Dismissing it answers null, so the app starts with no vault, as Cancel on the old prompt did.
- **`src/shell/vaultSwitcher.ts`.** The open and create items use the folder prompt. The old
  `askPath` is deleted.
- **`src/api.ts`.** `pickFolder(title, start?)` → `pick_folder`.
- **`src/mock/backend.ts`.** A `pick_folder` that browser tests arm with `setMockFolderPick`, in the
  same way as the clipboard mock.
  - The answer can be a path, null, or a pending promise.
  - Unarmed, it fails, as a system with no chooser does.
  - The calls are logged in `mockFolderPicks`.
- **Backend: `src-tauri/src/folder_dialog.rs` (new), and `pick_folder` in lib.rs.**
  - It is listed in build.rs, and `allow-pick-folder` is in capabilities/default.json, with the
    generated permission file. The existing `every_command_is_in_build_manifest_and_default_capability`
    test checks this.
  - It returns the chosen folder's absolute path, or `None` on Cancel. It opens and creates
    nothing; the existing `open_vault` / `create_vault` run when the user presses Enter.

## How the dialog is opened

- **Linux: `gtk::FileChooserNative`** in `SelectFolder` mode, from gtk 0.18, which was already a
  direct dependency. Nothing new was added.
  - Without a portal it is GTK's own file chooser dialog. With `GTK_USE_PORTAL=1` (or in a sandbox)
    it is the desktop portal's chooser.
  - It is built on the main thread (`run_on_main_thread`), transient for and modal over the Grove
    window that asked (`gtk_window()`). "New folder" is allowed.
  - It is shown non-blocking, and the answer comes from its `response` signal. No nested main loop
    is run, so tao's event loop keeps running.
  - The dialog is kept alive by its own response handler until it answers.
  - The async command waits on a channel in `spawn_blocking`, so no runtime worker is blocked.
- **Windows: the shell's `IFileOpenDialog`** with `FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM |
  FOS_PATHMUSTEXIST`, owned by the Grove window (`hwnd()`), so the window is modal behind it.
  - It runs on a `folder-chooser` thread of its own: COM single-threaded apartment, initialised and
    released around the call.
  - Cancel (`ERROR_CANCELLED`) answers `None`. The start folder is set with
    `SHCreateItemFromParsingName` + `SetFolder` when that folder exists.
  - It uses the `windows` crate. Tauri, tao and wry already build it on Windows: 0.62.2 in
    Cargo.lock.
  - It is now named directly in `[target.'cfg(windows)'.dependencies]`, with only
    `Win32_Foundation`, `Win32_System_Com`, `Win32_UI_Shell` and `Win32_UI_Shell_Common`. All four
    are already on in the Windows build: checked with
    `cargo tree --target x86_64-pc-windows-msvc -e features -i windows@0.62.2`.
  - So there is no new crate and no new feature. The only Cargo.lock change is the `windows` edge
    in grove's own dependency list. Linux builds do not compile it.
- **Other systems:** `pick_folder` returns an error; the notice says to type the path.

## Linux and Windows behaviour

- **Linux:** Browse opens GTK's folder chooser over the window. Choose a folder and press Select:
  the path fills. Cancel or Escape: nothing changes.
- **Windows:** Browse opens the standard Windows "Select Folder" dialog. It behaves the same way.
  Typed paths still work, including `C:\...` paths.
  - Path helpers keep the folder's own separator, and `C:` alone becomes `C:\`.
  - Not run on a real Windows machine (none here): see Known gaps.

## Tests

All builds and tests ran through gheavy, one job at a time. Logs are in /tmp/grove-s1208-si-out.

- **`scripts/test-s1208-si.mjs` (new; added to `npm test`).** Headless Chromium against the browser
  mock, with real clicks and keys. The mock's `pick_folder` is armed with each answer, so nothing
  opens on screen.
  - Open another vault: the prompt and Browse open instantly. There are no running animations, and
    the prompt's `animationName` is `none`.
  - Layout: Browse is a real `<button>` to the right of the path, on its row. The clear button sits
    between them and overlaps neither.
  - Cancel: the typed path, its row and the vault are unchanged. The chooser was asked once, with
    its title and starting at `/mock` (the folder the sample vault sits in).
  - No chooser on the system: a notice says to type the path, and the path stays.
  - Pick: the path field and its row are filled, the focus is back in the field, and nothing opens
    until Enter.
  - Keyboard: Tab from the path reaches Browse, and Enter on Browse picks. Escape with Browse
    focused closes the prompt.
  - A pick that answers after the prompt was dismissed reopens nothing and opens nothing.
  - Enter on an empty path does nothing (as before).
  - First launch (`askFirstVault`): it starts from the suggested path, with Browse and no start
    folder. The picked path plus Enter answers with that path; Escape answers null.
  - Create new vault: Browse is there too, titled "Choose where to create the vault". A typed name
    is kept: `Fresh SI` + pick `/tmp/grove-s1208-si-place` gives `/tmp/grove-s1208-si-place/Fresh SI`.
    Enter creates and opens it.
  - Open: Enter on a picked folder opens that vault (the window reloads into it). A path typed by
    hand still opens.
  - **Fails on c4f2f6d:** the first checks fail ("Open another vault..." has no Browse button), and
    the run stops at the missing button.
- **vitest:**
  - `src/shell/folderPrompt.test.ts`: `inFolder` and `parentFolder`, for POSIX and Windows paths
    and roots.
  - `src/vault.firstLaunch.test.ts`: with `isTauri` true and no last vault, `open` asks through the
    given prompt with the suggested path and opens its answer. A null answer opens nothing. A last
    vault is opened without asking.
- **Real app (`scripts/real-app-browse.sh`):** a debug build that loads the Vite dev server, inside
  a private headless sway.
  - The private session: its own `XDG_RUNTIME_DIR` and socket, `DISPLAY` unset, its own XDG config
    with no vault. It is the first launch.
  - Input: keys typed with wtype; the chooser's buttons clicked with the virtual pointer from
    `real-app-pointer.c`.
  - Steps:
    1. The clear button empties the suggested path, and a scratch path is typed.
    2. Tab, Enter: **GTK's "Open vault folder" chooser** opens over Grove.
    3. Click Cancel: the prompt and its typed path are unchanged, and no vault is saved.
    4. Enter on Browse again, Ctrl+L, type `<scratch>/Chosen vault/`, Enter, then click Select.
       The path field now reads `<scratch>/Chosen vault`, and still no vault is saved.
    5. Enter: Grove opens it. Its config.json `vault` is that folder, and the sidebar shows
       "Chosen vault" with its `Picked` note.
  - Result: 7 PASS, 0 FAIL (run /tmp/grove-s1208-si-app.PFK34w, with screenshots). Sway, Vite
    and the app were stopped afterwards.
  - Two earlier runs in this round found script problems, now fixed:
    - `wtype -k` Escape and Return did not act in GTK's chooser here, so its Cancel and Select
      buttons are clicked instead.
    - Ctrl+A and Backspace did not clear WebKit's field, so the clear button is used. The path
      typed in those runs did not exist, so they opened nothing.
- **Rust:**
  - `cargo build --offline` (Linux, debug): 0 errors. The same 5 dead-code warnings as main.
  - `cargo test --lib -- tests::every`: 4 passed. These include
    `every_command_is_in_build_manifest_and_default_capability`, which covers `pick_folder` in
    build.rs and the capability.
  - Windows: the function `windows_pick`, verbatim, checks with 0 errors for
    `x86_64-pc-windows-msvc` against `windows` 0.62.2 in a scratch crate.
  - The whole crate for `x86_64-pc-windows-msvc`: the same 24 errors as main, all in config_io.rs,
    fsutil.rs, history.rs and vault.rs (round SF's files). None are in the new code.
- **tsc `--noEmit`:** clean.
- **Full suite** (every `test` and `posttest` command, one by one, 131 commands): 126 passed.
  - vitest: 144 files, 2216 tests, all passed. Main was 142 files and 2211 tests; this round adds
    2 files and 5 tests.
  - Failed: test-r27a, test-r27g, test-canvas-notes and test-math. All four fail on main as well,
    as the SG merged-tree verification recorded.
    - test-r27a's only failure is the status-bar check. With CHECK_SOFT=1 it gives the same 34
      PASS and the same 1 FAIL on c4f2f6d and on this branch, including all its typed
      open/create vault checks.
  - Failed: test-bases-card-links (a timing flake). Rerun alone, it passed.
  - test-r27f and test-r27t, which cover the vault switcher's menu: passed.

## Net line change

Against c4f2f6d: +777 −32, net **+745**.
- App code: net +176. That is folderPrompt.ts 105, prompt.ts +32, prompt.css 36, api.ts 6, vault.ts +2,
  main.ts +1, and vaultSwitcher.ts −6 (the old `askPath` is gone). The mock is +19.
- Rust and config: net +131. That is folder_dialog.rs 113, lib.rs 9, Cargo.toml 6, build.rs 1,
  capability +1 and Cargo.lock 1. The generated permission file is +11.
- Tests and scripts: +408. That is test-s1208-si.mjs 197, real-app-browse.sh 130, and two vitest files 81.

## Known gaps

- **The Windows dialog is compile-checked, not run.** No Windows machine or VM is available.
  - The function is checked verbatim against the real `windows` 0.62.2 crate for
    `x86_64-pc-windows-msvc`, in a scratch crate (/tmp/grove-s1208-si-wincheck) that includes it:
    0 errors.
  - The whole crate still does not check for Windows on main: 24 errors, all in config_io.rs,
    fsutil.rs, history.rs and vault.rs (the unix-only code round SF is fixing). None are in
    folder_dialog.rs or lib.rs's new command. Once SF is merged, the whole crate's Windows check
    covers this file too.
- **The real-app check drives the first-launch prompt only.** The switcher's open and create
  prompts are the same component and the same command; they are covered in the browser test. Its
  run has no pointer, so it does not click the sidebar footer.
- **Create + Browse picks the parent, not the vault folder itself.** This matches `create_vault`
  (a new folder name in an existing parent). A folder made with the chooser's "New folder" button
  already exists, so it is opened with Open rather than Create.
- **macOS and other systems have no chooser.** The notice says to type the path.
