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
    - Cancel (null) changes nothing, and the keyboard goes back to the path field (review r1).
    - An error (no chooser on this system) shows a notice: "Could not open the folder chooser.
      Type the folder path instead." The prompt and the path stay.
    - An answer that arrives after the prompt was closed is ignored.
  - **Open:** the picked folder is the path.
  - **Create:** the picked folder is the place the new vault goes.
    - The path becomes `<folder>/` (or `<folder>\` on Windows), so the name can be typed.
    - The name is the last part of the path field, by the path rules of the system Grove runs on
      (review r2), and it is
      kept after the folder: `Fresh SI` + pick `/tmp/x` gives `/tmp/x/Fresh SI`. A second Browse
      keeps that name (review r1).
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
  - It is created and shown on the owner window's own UI thread (Tauri's main thread, through
    `run_on_main_thread`), which is already a COM single-threaded apartment. COM is initialised
    (S_FALSE) and released around the call. Review r3 moved it there from a thread of its own; see
    "Review r3 fixes".
  - Cancel (`ERROR_CANCELLED`) answers `None`. The start folder is set with
    `SHCreateItemFromParsingName` + `SetFolder` when that folder exists.
  - It uses the `windows` crate. Tauri, tao and wry already build it on Windows: 0.62.2 in
    Cargo.lock.
  - It is now named directly in `[target.'cfg(windows)'.dependencies]`, with only
    `Win32_Foundation`, `Win32_System_Com`, `Win32_UI_Shell`, `Win32_UI_Shell_Common` and
    `Win32_UI_WindowsAndMessaging` (for `IsWindow`; review r2 added it, and r3 dropped r2's
    `Win32_System_Threading` again). All five are already on in the Windows build (tao and wry
    turn them on): checked with
    `cargo tree --target x86_64-pc-windows-msvc -e features -i windows@0.62.2`.
  - So there is no new crate and no new feature. The only Cargo.lock change is the `windows` edge
    in grove's own dependency list. Linux builds do not compile it.
- **Other systems:** `pick_folder` returns an error; the notice says to type the path.

## Linux and Windows behaviour

- **Linux:** Browse opens GTK's folder chooser over the window. Choose a folder and press Select:
  the path fills. Cancel or Escape: nothing changes.
- **Windows:** Browse opens the standard Windows "Select Folder" dialog. It behaves the same way.
  Typed paths still work, including `C:\...` paths.
  - Path helpers use Windows rules there (`\` and `/`, drive and UNC roots) and keep the
    folder's own separator. On Linux only `/` separates (review r2).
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
  - `cargo test --lib -- tests::every folder_dialog tests::open_vault tests::a_windows_name
    tests::a_root_that tests::a_new_folder smoke queue_exit`: 29 passed and 1 ignored after
    review r10. That is r9's 22, r10's swapped-link test, and the 6 queue_exit tests now in the
    filter. After review r9: 22 (r9 added the folder-name, moved-parent and Create-through-a-link
    tests); after review r8: 19;
    after r7: 18; after r6: 17; after r5: 16; after r4: 15. That is 11 without the 4 smoke tests; r4 split the `open_vault`
    path test in two. After review r3 it was 10 passed and 1 ignored. r3 dropped r2's Windows stand-in tests and its synthetic GLib test,
    and added the `open_vault` path test and the ignored GTK test (run by
    `scripts/real-gtk-chooser.sh` in a private headless sway). These include
    `every_command_is_in_build_manifest_and_default_capability`, which covers `pick_folder` in
    build.rs and the capability.
  - Windows: folder_dialog.rs, verbatim (its `//!` lines dropped), checks with 0 errors for
    `x86_64-pc-windows-msvc` against `windows` 0.62.2 in a scratch crate with a small `tauri`
    stand-in (`hwnd`, `run_on_main_thread`, `spawn_blocking`).
  - The whole crate for `x86_64-pc-windows-msvc`: the same 24 errors as main, all in config_io.rs,
    fsutil.rs, history.rs and vault.rs (round SF's files). None are in the new code.
- **tsc `--noEmit`:** clean.
- **Full suite** (every `test` and `posttest` command, one by one, 131 commands): 127 passed
  after review r1 (126 before it; see below).
  - vitest: 144 files, 2220 tests after review r2, all passed. Main was 142 files and 2211
    tests; this round adds 2 files and 9 tests.
  - Failed: test-r27a, test-r27g, test-canvas-notes and test-math. All four fail on main as well,
    as the SG merged-tree verification recorded.
    - test-r27a's only failure is the status-bar check. With CHECK_SOFT=1 it gives the same 34
      PASS and the same 1 FAIL on c4f2f6d and on this branch, including all its typed
      open/create vault checks.
  - Before review r1, test-bases-card-links also failed once (a timing flake). Rerun alone, it
    passed. In the r1 run it passed with the rest.
  - test-r27f and test-r27t, which cover the vault switcher's menu: passed.

## Net line change

Against c4f2f6d, after review r10 (notes and brief left out): +2417 −79, net **+2338**. After r9
it was net +2228, after r8 net +2156, after r7 net +2100, after r6 net +1841, after r5 net +1649,
after r4 net +1475, after r3 net +1341, after r2 net +1224, after r1 net +969, and before r1 net
+745.
- App code: net +430. That is folderPrompt.ts 228, prompt.ts +52, vault.ts +42, prompt.css 40,
  vaultWrite.ts +23, vaultSwitcher.ts +21, api.ts +10, vaultSwitch.ts +6, main.ts +4 and
  recentVaults.ts +4. The mock is +34.
- Rust and config: net +745. That is folder_dialog.rs 413 (169 of them its tests), lib.rs +309,
  vault.rs +15, write_dispatch.rs +1, Cargo.toml 6, build.rs 1, capability +1 and Cargo.lock 1.
  The generated permission file is +11.
- Tests and scripts: +1119. That is test-s1208-si.mjs 427, real-app-browse.sh 142,
  real-gtk-chooser.sh 46, smoke.rs +67, and vitest 424: vaultless.test.ts 125,
  vault.firstLaunch.test.ts 112, folderPrompt.test.ts 97, vaultSwitcher.openers.test.ts 44,
  saveBarrier.test.ts +29 and recentVaults.test.ts +27.

## Known gaps

- **The Windows dialog is compile-checked, not run.** No Windows machine or VM is available.
  - folder_dialog.rs itself (only its `//!` lines dropped) is checked against the real `windows`
    0.62.2 crate for `x86_64-pc-windows-msvc`, in a scratch crate (/tmp/grove-s1208-si-wincheck)
    with a small stand-in for the Tauri items it uses (`WebviewWindow::hwnd`,
    `run_on_main_thread`, `spawn_blocking`). The real Tauri calls are type-checked in the
    whole-crate check.
  - The whole crate still does not check for Windows on main: 24 errors, all in config_io.rs,
    fsutil.rs, history.rs and vault.rs (the unix-only code round SF is fixing). None are in
    folder_dialog.rs or lib.rs's new command. Once SF is merged, the whole crate's Windows check
    covers this file too.
- **The real-app check drives the first-launch prompt only.** The switcher's open and create
  prompts are the same component and the same command; they are covered in the browser test. The
  script has a virtual pointer (it clicks the chooser's buttons and the clear button), but it
  does not open the vault switcher from the sidebar footer.
- **Create + Browse picks the parent, not the vault folder itself.** This matches `create_vault`
  (a new folder name in an existing parent). A folder made with the chooser's "New folder" button
  already exists, so it is opened with Open rather than Create.
- **Create + Browse, then an edit:** any edit makes the path typed (review r4), so it is the
  field's text, trimmed. A browsed parent that ends in a space is inside the path and survives
  the trim. A parent whose name holds a line break cannot be held by the one-line field, so
  since review r5 Create refuses it with a notice. Open still opens such a folder when the
  Browse result is untouched.
- **Windows exact paths** refuse any folder name ending in a dot or a space (review r5), and so
  does Create for a browsed parent (review r6). Grove cannot open or create in such a folder on
  Windows; its sibling is never used in its place.
- **A vault root that is not valid Unicode** (reached, for example, through a Unicode link) is
  refused (review r6). Grove names its root as text, and such a root's text would name another
  folder.
- **A first launch dismissed with no vault** starts an empty window (review r6). The rest of
  startup is not covered by a real-app run (see Review r6 fixes). Settings changed there apply to
  that window only and are not saved (review r7); a notice says so at the first change.
- **macOS and other systems have no chooser and no in-app folder browser.** Browse shows a notice
  saying to type the path. That is enough for Grove's systems, Linux and Windows (FIX_SI_r1 put an
  in-app browser out of scope).

## Review r1 fixes

Review r1 of f8d11ba (FIX_SI_r1) gave two blockers and six should-fixes. Each is fixed below, with
the test that covers it.

### Blocker 1: empty Enter on first launch

- **Problem:** the first-launch prompt ignored Enter on an empty path (the switcher's rule), so a
  user who cleared the path could not start without a vault. The old `window.prompt` answered
  "no vault" there.
- **Fix:** `openFolderPrompt` takes `emptyEnter`. With it, Enter on an empty (or blank) path closes
  the prompt and answers `""`. `askFirstVault` sets it and turns `""` into null, so `open` starts
  with no vault, as before. Its hint says so: "Type a folder path, or Browse. Enter with no path
  starts without a vault." Manage vaults does not set it, so empty Enter there still does nothing.
- **Tests (test-s1208-si.mjs):** the clear button empties the suggested path, then Enter answers
  the first launch with no vault and closes the prompt. "Enter on an empty path does nothing" still
  passes for Open another vault.

### Blocker 2: a chooser that outlives its window, and two choosers at once

- **One chooser at a time:** `pick` takes a process-wide slot (`InFlight`, an `AtomicBool`) before
  it opens anything, and frees it when the command finishes, by any path. A second `pick_folder`
  while one is open returns the error "a folder chooser is already open" and opens nothing. The
  prompt also keeps one pick per window (`picking`): Browse does nothing while a pick is pending,
  even in a new prompt.
- **No owner, no chooser:** on Linux, if the window has no GTK window any more, the command answers
  the error "folder chooser: the window that asked is gone". On Windows the same happens when the
  window has no HWND. The prompt then shows its notice ("Type the folder path instead"). No
  unowned chooser is opened.
- **The owner closes while the chooser is open (Linux):** the chooser is connected to its parent's
  `destroy` signal. When the parent goes, the chooser is destroyed and the command answers null
  (cancelled), so `pick_folder` completes and the slot is freed. When the chooser answers first,
  the `destroy` handler is disconnected. Either way the answer is sent once.
- **Windows:** the dialog is shown modal to the owner HWND. Windows destroys owned windows with
  their owner, so `Show` returns and the command completes. This is not run (no Windows here).
- **Tests:**
  - Rust: `one_chooser_at_a_time` (the second take fails with that error; once the first is
    dropped, a chooser opens again).
  - test-s1208-si.mjs, with the mock's pick held open: the prompt closes while the pick is
    pending; Browse in a new prompt asks no second chooser (1 pick logged); the late answer fills
    nothing and opens nothing; once it answered, Browse opens a chooser again.

### Should-fix 1: focus after Cancel and errors

- After every Browse answer (a pick, Cancel or an error), the focus goes back to the path field if
  the prompt is still open. The path is not changed by Cancel or an error.
- **Tests:** after Cancel and after an error the focus is in the path field. Typing "x" right
  after Cancel lands in the path (`/tmp/grove-s1208-si-typedx`) and asks no new chooser. The real
  app checks the same: after clicking the chooser's Cancel, typing `z` changes the path field.

### Should-fix 2: the keyboard stays in the first-launch prompt

- `prompt.ts`: when a prompt has a control beside its input (Browse), Tab and Shift+Tab go between
  the input and that control and never leave the prompt. Escape from the control closes the prompt
  (the input already handled Escape). A mousedown on the prompt's background no longer takes focus
  out of the input.
- **Tests:** Tab and Shift+Tab from the path give Browse, path, Browse, path. On first launch,
  Tab, Tab, Shift+Tab leave the keyboard in the prompt, and Escape from there answers no folder.

### Should-fix 3: COM init and non-UTF-8 paths

- **Windows:** the result of `CoInitializeEx` is checked before `CoCreateInstance`. On failure the
  command returns that error and does not call `CoUninitialize`. After success, every interface is
  dropped before `CoUninitialize`.
- **Linux:** a chosen folder whose path is not valid UTF-8 is an error ("the chosen folder's name is
  not valid Unicode; type its path instead"), not a path with replaced characters. Windows' path
  text uses the same message.
- **Tests:** Rust `a_path_that_is_not_unicode_is_an_error_not_a_substitute` (`/tmp/caf\xe9`).
  The Windows function, verbatim, checks with 0 errors in the scratch crate.

### Should-fix 4: platform path rules

- A path counts as Windows only if it starts with a drive (`C:\`, `C:/`) or a UNC share
  (`\\server\...`). For any other path, `/` is the only separator, and a backslash is part of a
  name.
- `parentFolder` (where the switcher's chooser starts) stops at the root: `/`, `C:\`, or the UNC
  share root `\\server\share\`. For `\\server\share\Vault` it gives `\\server\share\`; at the
  share root it gives none.
- **Create:** the name kept after Browse is the last part of the path field, split by those rules.
  `.`, `..` and a bare `C:` give no name. A second Browse therefore keeps the typed name and only
  changes the place.
- **Tests:** vitest `folderPrompt.test.ts` (POSIX backslash names, UNC and drive roots, repeat
  Browse) and test-s1208-si.mjs: `Fresh SI` + pick `place` then pick `place2` gives
  `/tmp/grove-s1208-si-place2/Fresh SI`.

### Should-fix 5: real typing

- test-s1208-si.mjs types paths with real character key events (keyDown with text, then keyUp,
  one per character) instead of setting the value.
- **Checks:** a typed path is the path and its row; ArrowDown and ArrowUp keep the path, its row
  and the focus; the clear button empties the first-launch path; Enter on that empty path answers
  no vault (Blocker 1); a typed path opens its vault.

### Should-fix 6: the real-app run's session bus

- `real-app-browse.sh` points `DBUS_SESSION_BUS_ADDRESS` at a socket path in its private runtime
  dir that does not exist, and sets `GTK_USE_PORTAL=0` and `GIO_USE_VFS=local`, so GTK uses its
  own chooser in the private sway and cannot reach the desktop's portal. `NO_AT_BRIDGE=1` keeps
  the accessibility bus away too.

### Nit

- The notes no longer say the real-app run had no pointer. It has one (it clicks the clear button
  and the chooser's buttons); it just does not open the switcher.

### Results after the fixes

All through gheavy, one job at a time. Logs are in /tmp/grove-s1208-si-out/r5.

- `cargo build --offline`: 0 errors, the same 5 warnings as main.
- `cargo test --lib -- tests::every folder_dialog`: 6 passed.
- Windows: the scratch crate with `windows_pick` verbatim: 0 errors. Whole crate
  (`x86_64-pc-windows-msvc`): the same 24 errors as main, all in config_io.rs, fsutil.rs,
  history.rs and vault.rs; none in folder_dialog.rs or lib.rs (log /tmp/grove-s1208-si-out/r6-win.log).
- tsc: clean. vitest: 144 files, 2218 tests passed.
- test-s1208-si.mjs: 41 PASS, 0 FAIL. On c4f2f6d it still fails at the first checks (no Browse).
- Real app (`scripts/real-app-browse.sh`, run /tmp/grove-s1208-si-app.Y8G4P7, no session bus):
  8 PASS, 0 FAIL. GTK's chooser opened; Cancel kept the path; typing after Cancel went into the
  path; Select filled it; Enter opened "Chosen vault". Sway, Vite and the app were stopped.
- Full suite (131 commands, one by one): 127 passed. The 4 failures are the ones that fail on main:
  test-r27a, test-r27g, test-canvas-notes and test-math.

## Review r2 fixes

Review r2 of 68df342 (FIX_SI_r2) gave one blocker and two should-fixes. All three are fixed.

### Blocker: Windows owner closing before the chooser shows

- **Problem:** the owner's HWND was looked up, then the chooser thread started COM and set up the
  dialog before `Show`. If the window closed in between, `Show` still got the old handle. If a
  chooser then opened and waited, the slot stayed taken and Browse was blocked everywhere.
- **Fix:** the owner going away now covers the whole time from the lookup to the answer.
  - **One answer (`Settle`):** the command's answer is sent once, by whichever comes first: the
    chooser thread's answer, or the owner's Tauri `Destroyed` event. Later answers are dropped.
  - **The owner's `Destroyed` event** (registered before the thread starts) answers `None` at
    once. The command finishes and the slot is freed even while the chooser thread is still
    starting, so Browse works again from any other window. If the chooser thread had not answered
    yet, the event also posts `WM_CLOSE` to the shown windows of that thread (the dialog, if it is
    up), which cancels it. It only does that when it answered first, so the thread is still
    running and its id cannot belong to another thread.
  - **Right before `Show`**, the chooser thread checks that nothing has answered yet and that the
    owner is still a window (`IsWindow`) of the same UI thread as at the lookup
    (`GetWindowThreadProcessId`). Otherwise it answers "the window that asked is gone" and no
    chooser opens.
  - **A close in the last instant** (after that check, before `Show` makes its window): `Show`
    creates its dialog under a handle that is no longer a window, which fails, so no chooser
    opens. The `Destroyed` event has already answered and freed the slot.
  - **A close while the chooser is open:** Windows destroys an owned dialog with its owner, and
    `Show` returns. The `Destroyed` event has already answered `None`.
- **Lookup:** a handle with no owning thread (already gone) is refused before any thread starts.
- **Tauri:** there is no way to remove a window event handler, so each Browse on Windows leaves a
  small closure on its window. It holds only the shared answer (empty once answered) and a
  thread id.
- **Features:** this uses `Win32_UI_WindowsAndMessaging` and `Win32_System_Threading` from the
  same `windows` 0.62.2. Both are already on in the Windows build (tao and wry), so nothing new is
  compiled.
- **Not run on Windows** (none here). Checked by compiling, and by Rust tests of the shared state
  that run on Linux:
  - `owner_closing_before_the_chooser_shows`: the `Destroyed` answer gives the command `None` and
    frees Browse at once; the chooser thread's check before `Show` then refuses, whether or not
    the handle still looks alive, and its own late answer is dropped.
  - `owner_gone_at_the_check_before_show`: no chooser; the command answers "the window that asked
    is gone" (the front end's notice says to type the path); the `Destroyed` that follows is
    dropped; Browse is free.
  - `owner_closing_while_the_chooser_is_open`: the command answers `None` and Browse is free; the
    chooser's late answer (even a folder) is dropped.
  - `the_chooser_answers_once`: the first answer wins and the slot is freed when the command ends.
  - The whole of folder_dialog.rs compiles for `x86_64-pc-windows-msvc` in the scratch crate
    (Windows API calls, borrows and threads), and the whole-crate check shows no error in it.

### Should-fix 1: GTK chooser hidden with no response

- **Problem:** if GTK hid or destroyed the chooser without a `response`, nothing answered and the
  slot stayed taken while the window stayed open.
- **Fix:** the chooser's `notify::visible` handler answers `None` when it becomes hidden, but only
  on the next idle turn of the main loop. GTK hides a native dialog just before it emits
  `response`, in the same call, so a normal Select or Cancel answers first, and the idle `None`
  is then dropped. A hide or destroy with no response answers `None`.
- **Test:** `a_hidden_chooser_answers_none_unless_a_response_follows` runs the same idle step on
  a real GLib main context. Hidden then answered (GTK's order) gives the folder; hidden alone
  gives `None` and frees Browse. A response-less hide cannot be caused from the chooser's own
  buttons, so the real-app run still covers Select and Cancel only.

### Should-fix 2: path rules by platform, not by syntax

- **Problem:** a Linux path starting with `//` (for example `//tmp/Notes`) was read as a UNC share.
- **Fix:** `inFolder` and `parentFolder` use the rules of the system Grove runs on
  (`navigator.platform` starts with `Win`, as `isMac` in keys.ts is read):
  - On Windows, `\` and `/` separate, and a root is a drive or a UNC share.
  - Elsewhere only `/` separates. `/` is the only root, and `//tmp/Notes` is an ordinary path.
  - Both take the platform as an optional last argument, for tests.
- **Tests (vitest):** on Linux, `inFolder("//tmp/Notes", "A\B")` gives `//tmp/Notes/A\B`,
  `parentFolder("//tmp/Notes")` gives `//tmp`, and `C:\Notes\Vault` is not a drive. On Windows,
  the same `//tmp/Notes` is a share root, and a relative path has no start folder. The earlier
  cases run with the platform their paths belong to.

### Real-app script

- The first real-app run after these fixes failed at its last step for a reason in the script:
  in GTK's location field the "t" of `/tmp` typed right after the "/" was lost, so the chooser
  returned `/mp/.../Chosen vault`, which does not exist, and Enter opened nothing (screenshots in
  /tmp/grove-s1208-si-app.8NZkoS). The script now waits for the field to open, types the "/"
  alone and the rest more slowly. Two runs after that: 8 PASS, 0 FAIL each.

### Results after the fixes

All through gheavy, one job at a time. Logs are in /tmp/grove-s1208-si-out/r7a, r7 and r8.

- `cargo build --offline`: 0 errors, the same 5 warnings as main.
- `cargo test --lib -- tests::every folder_dialog`: 11 passed (the 4 manifest tests and the 7
  folder_dialog tests, 5 of them new).
- Windows: folder_dialog.rs in the scratch crate, for `x86_64-pc-windows-msvc`: 0 errors. Whole
  crate: the same 24 errors as main, in config_io.rs, fsutil.rs, history.rs and vault.rs; none in
  folder_dialog.rs.
- tsc: clean. vitest: 144 files, 2220 tests passed (2 more than after r1).
- test-s1208-si.mjs: 41 PASS, 0 FAIL.
- Real app (private headless sway, no session bus): 8 PASS, 0 FAIL, twice
  (/tmp/grove-s1208-si-app.6Tywa1 and /tmp/grove-s1208-si-app.BdPMPS). Sway, Vite and the app
  were stopped.
- Full suite (131 commands, one by one): 127 passed. The 4 failures are the ones that fail on main:
  test-r27a, test-r27g, test-canvas-notes and test-math.

## Review r3 fixes

Review r3 of 0ac3d17 (FIX_SI_r3) gave two Windows blockers, two should-fixes and a nit. All are
fixed. The Windows design is replaced by a smaller one; the reasoning is below.

### Blockers 1 and 2: the Windows chooser now runs on the owner's own UI thread

- **Problems in r2's design:**
  - The chooser ran on a thread of its own, while the owner lived on Tauri's main thread.
  - Owner loss raced with the launch: the thread could pass its check and then call `Show` after
    the owner was gone.
  - The `Destroyed` handler could post `WM_CLOSE` by a thread id that might already be reused.
  - The slot could be freed before the old chooser had stopped.
  - The handler registration was queued rather than confirmed, and it piled up per Browse.
- **Design now:** `show` hands one task to the main thread (`run_on_main_thread`). That task looks
  up the owner's HWND, creates and sets up the dialog, checks the owner with `IsWindow` right
  before `Show`, runs `Show` modally over the owner, and releases the dialog. Only after all that
  does it send the answer. The slot is held by the waiting command until that answer, so it is
  never freed while a chooser exists.
- **Why this closes the gaps:**
  - **No other thread can destroy the owner.** Win32's `DestroyWindow` rule is that only the
    thread that created a window can destroy it. The owner was created on Tauri's main thread,
    and the chooser task is running on that thread. Between `IsWindow` and `Show` no other code
    runs there, so the owner checked is the owner `Show` gets. There is no launch gap and no
    stale or reused HWND to rely on.
  - **No cross-thread cancel.** With no other thread involved, there is no thread id, no
    `WM_CLOSE`, and no per-Browse event handler, so nothing builds up (this also settles the nit).
  - **While `Show` is open,** its modal loop runs on the main thread. tao's Windows runner sees
    its handler is busy and queues its own events instead of re-entering Tauri
    (`EventLoopRunner::should_buffer` in tao 0.37.1; WM_PAINT is guarded the same way). Tauri's
    events, including a close request and other windows' `run_on_main_thread` work, therefore
    wait until the chooser closes. The owner is disabled behind the modal chooser.
  - **The owner destroyed during `Show`** can only happen on this same thread, from inside the
    modal loop (for example a synchronous Tauri command from another window that destroys it).
    Windows then destroys the owned chooser with its owner. That is documented `DestroyWindow`
    behaviour for owned windows. `Show` returns, the dialog is released, and only then is the
    answer sent and the slot freed.
  - **The task dropped unrun** (the event loop is gone) drops the answer's sender, which the
    command reads as a cancel and frees the slot.
- **The one assumption left:** `Show` creates its window before it dispatches any message. If it
  dispatched one first, and that message's handler destroyed the owner, `Show` would be creating
  under a destroyed handle. Even then, nothing on another thread could reuse the handle in that
  instant, and the slot would still be held until `Show` returns.
- **Cost:** while the chooser is open, Tauri's main-thread work for other windows waits, as with
  any modal dialog. Their web content keeps running.
- **Not run on Windows** (none here). Checked by compiling:
  - folder_dialog.rs whole in the scratch crate: 0 errors.
  - The whole crate: the same 24 errors as main, none in this file.
- **Tests that run on Linux** (the shared slot and answer logic):
  - `browse_stays_refused_until_the_chooser_has_answered`: every second Browse is refused while
    the chooser is open, there is no answer until it closes, and Browse is free after the answer.
  - `a_chooser_task_dropped_unrun_is_a_cancel`.
  - `one_chooser_at_a_time` and `the_chooser_answers_once`, as before.
  - r2's three Windows owner-race tests are gone with the design they tested.

### Should-fix 1: a real GTK test through GTK's own signals

- The production GTK code is now one function, `gtk_chooser(parent, title, start, answer)`. The
  app calls it on the main thread with the Grove window, and the test calls it with a plain GTK
  window.
- **`gtk_chooser_answers_once_however_it_goes_away`** (ignored in the normal run because it needs
  a display) is run by the new `scripts/real-gtk-chooser.sh` in a private headless sway. That
  script uses the same isolation as real-app-browse.sh: its own runtime dir and socket,
  `DISPLAY` unset, no session bus, `GTK_USE_PORTAL=0`. Each step opens a real chooser, checks it
  is shown, that there is no answer yet and that a second Browse is refused, then:
  1. `hide()` with no response: answers `None`, and Browse is free.
  2. `destroy()` with no response: answers `None`, and the next chooser opens.
  3. **Select** in GTK's own dialog (`response(Accept)` on the `GtkFileChooserDialog` inside the
     native chooser, so GTK's own hide-then-response path runs): answers the folder. The folder
     is a scratch folder whose name ends in a space (`.../Vault `), and it comes back exactly.
  4. **Cancel** in GTK's own dialog: `None`.
  5. The window that asked is destroyed while its chooser is open: `None`, and the chooser is
     gone. A chooser over a second window then opens and answers.
  - The test waits at most 5 s for each answer, so a chooser that never answers fails it rather
    than hanging.
- **The test fails without the fix:** with the `notify::visible` handler disconnected, it fails
  at step 1 (the chooser never answered). That check ran in the gate before the real runs.

### Should-fix 2: a browsed folder is kept exactly through Enter

- **Problem:** a folder named `Vault ` (trailing space) filled the path exactly, but the prompt's
  row and `open_vault` trimmed it. Enter then opened a sibling `Vault`, or failed.
- **Front end:** the folder prompt remembers what Browse last put in the path. If the path is
  still exactly that at Enter, it is used as is. Anything typed is trimmed, as before.
  `askFirstVault` no longer trims again: typed paths arrive trimmed already.
- **Backend:** `open_vault` now opens the path exactly as given when that is a folder, and
  otherwise the trimmed path, as before (`vault_folder` in lib.rs). Typed paths arrive trimmed,
  so for them nothing changes. `create_vault` is unchanged: a browsed parent is always followed
  by a separator and a typed name, so trimming cannot cut into the parent. Its trim is in
  fsutil.rs, which is round SF's.
- **The mock does the same:** `open_vault` keeps a path exactly when `pick_folder` answered it.
  The picked folders are kept in sessionStorage, and so is the saved vault, without trimming. A
  vault switch reloads the page and reopens the vault, and a real folder is still on disk then.
- **Tests:**
  - Rust `open_vault_keeps_an_exact_folder_and_trims_a_typed_path`, under
    /tmp/grove-s1208-si-unit-*. With both `Vault ` and `Vault` present, each opens itself. A
    padded typed path opens the trimmed folder, and a missing or blank path is refused.
  - test-s1208-si.mjs: Browse to `.../Vault ` keeps it in the field and its row, and Enter opens
    `Vault `. A path typed with real keys and trailing spaces still shows trimmed and opens the
    trimmed folder.
  - The real GTK test's Select returns `.../Vault ` exactly.

### Nit

- The per-Browse Windows event handlers are gone with the threaded design (see above).

### Results after the fixes

All runs went through gheavy, one job at a time. Logs are in /tmp/grove-s1208-si-out (r9a–r9f).
- `cargo build --offline` (Linux, debug): 0 errors. The same 5 dead-code warnings as main.
- `cargo test --lib -- tests::every folder_dialog tests::open_vault_keeps`: 10 passed, 1 ignored
  (the GTK test, run by the next item).
- `scripts/real-gtk-chooser.sh` (private headless sway, no session bus, no portal): 6 PASS and
  `test result: ok. 1 passed`, twice (/tmp/grove-s1208-si-gtk.08tnuS and .S7YPUI). Its Select
  answered `.../Vault ` exactly.
  - Mutation: with the `notify::visible` handler replaced by one that does nothing, the test
    fails ("the chooser never answered" at its hide step). The file was restored and compared
    byte for byte.
- Windows: folder_dialog.rs checks with 0 errors for `x86_64-pc-windows-msvc` in the scratch crate.
  The whole crate gives the same 24 errors as main, all in round SF's files, none in
  folder_dialog.rs.
- tsc: clean. vitest: 144 files, 2220 tests passed.
- test-s1208-si.mjs: 45 PASS (41 before, plus the 4 trailing-space checks). On c4f2f6d it
  still fails at the first Browse checks.
  - The first run of the new Enter check failed: the mock trimmed the vault when the page
    reloaded into it. The mock now keeps picked folders and the saved vault exactly (see
    should-fix 2), and the rerun passed.
- Real app (`scripts/real-app-browse.sh`): 8 PASS, 0 FAIL (/tmp/grove-s1208-si-app.Rnv904).
- Full suite (131 commands, one by one, r9b): the 4 failures that fail on main (test-r27a,
  test-r27g, test-canvas-notes, test-math), plus test-s1208-si at the mock trim above. The reruns
  after the mock fix:
  - test-s1208-si, test-r27f and test-r27t: passed.
  - test-r27a with CHECK_SOFT=1: 34 PASS and only the status-bar FAIL, as on main.
  - test-bases-card-links is flaky on c4f2f6d too. In 3 runs each, c4f2f6d failed 2 times and
    this branch failed 2 times. Every failure but one was at the same step, where the test's
    `scrollTo` finds no element. The other branch failure was a "List embedded" notice check.
    Over this round it passed 4 times and failed 4 times on this branch. This round changes no
    Bases code; it changes the mock only for folders that `pick_folder` answered.

## Review r4 fixes

FIX_SI_r4 / REVIEW_SI_r4.md, against 38609b28. The main-thread Windows design is kept.

### Blocker 2 and should-fix 2: where a path came from travels with it

- **Problems:**
  - The prompt told a browsed path from a typed one by comparing text. Typing the same padded
    text after Browse still counted as browsed. A browsed name with a line break was changed by
    the one-line input before the comparison.
  - `open_vault` tried the exact path, then quietly fell back to the trimmed one. If the browsed
    `Vault ` was renamed or removed before Enter, its sibling `Vault` opened instead.
- **Front end (folderPrompt.ts, prompt.ts):**
  - The prompt keeps Browse's answer apart from the input's text. The row and Enter use that
    answer, exactly, until the user edits. `openPrompt` has a new `onEdit` hook, called on every
    `input` event and on the clear button, before the rows are rebuilt. The folder prompt drops
    the Browse answer there. A Browse that fills the field calls `setQuery`, which is not an
    edit. The path is then typed and trimmed, as always.
  - `choose(path, exact)` says which it is. `askFirstVault` answers `{ path, exact }`.
  - No other prompt sets `onEdit`, so they are unchanged.
- **Backend (lib.rs, write_dispatch.rs):**
  - `open_vault` takes an optional `exact` flag. Without it nothing changes: the path is trimmed
    and `~` expanded.
  - With `exact`, the path must be an absolute path to a folder, as given. Otherwise it is
    refused with "not a folder: ...". There is no fallback, so it can never open a sibling.
  - `api.openVault(path, exact)` sends `exact` only when it is true.
- **Who sends `exact`:**
  - Open with an untouched Browse result.
  - A recent vault (see blocker 1).
  - The last vault at startup: the backend gave that path back, so it is no longer trimmed on the
    way back in.
  - The switch's own rollback, which reopens the vault it left (`restoreRoot` passes the
    backend's path).
  - Create is unchanged: `create_vault` keeps its trim, which is in fsutil.rs, round SF's file.
    The browsed parent is inside the path, so the trim does not reach it.
- **A refused exact open** goes through the switch's existing failure path. The notice says
  "Could not open vault.", the prompt is closed, and the vault stays as it was.

### Blocker 1: recent vaults keep the backend's path

- `addRecent` and `readRecents` no longer trim paths or names. A blank path is still dropped,
  and a blank name still falls back to the folder name.
- `Vault ` and `Vault` are two entries now. The one open is checked, and a click opens its own
  path with `exact`.
- Paths saved by the earlier code were always trimmed, so nothing already stored changes.

### Should-fix 1: Windows, other windows while the chooser is open

(Qualified in review r5, below: the limits of this explanation.)

The design stays modal on the main thread, because the owner and slot guarantees come from it.
r2's chooser thread could not be cancelled safely, and a cross-thread owner also joins the two
threads' input queues. Checked in the locked sources:
- **Command replies keep flowing.** Tauri's IPC is a custom protocol. WebView2 raises
  `WebResourceRequested` through the message loop, which the chooser's modal loop pumps.
  - Tauri's handler (tauri 2.12.4 `ipc/protocol.rs`) calls `on_message` right there. Async
    commands run on the async runtime.
  - The reply goes through wry 0.57.0's `RequestAsyncResponder`, inline on the main thread or
    via `dispatch_handler` from any other thread (webview2/mod.rs).
  - `dispatch_handler` posts `Wry::ExecMsg` to the webview's own subclassed window. The modal
    loop dispatches that too, so it does not pass through tao.
  - So another window's commands, file reads and saves included, are answered while the
    chooser is open. Its web content, typing and scrolling keep running too.
- **What waits:** Tauri work sent through tao's event loop proxy from other threads. That is
  `send_user_message` in tauri-runtime-wry 2.12.2, used for `emit` and `eval` and native window
  operations. Close requests and other tao window events from other windows wait as well.
  - tao 0.37.1's runner sees its handler is busy and queues these events in
    `event_buffer`. It runs them in order once `Show` returns (`dispatch_buffered_events`).
  - So, for example, a vault-change event emitted to another window arrives when the chooser
    closes, and closing another Grove window takes effect then. Nothing is dropped.
- **Bounded:** the wait lasts exactly as long as the chooser is open. That is one user action,
  at most one chooser in the process (the slot), and it does not depend on any timer or other
  window. I judged that acceptable for a modal system dialog, rather than give up the owner and
  slot guarantees r3 established.
- Not run on Windows (none here). This is source reading, not a measurement.

### Nit: the sibling Rust fixture is Linux only

- `open_vault_never_swaps_a_browsed_folder_for_its_trimmed_sibling` is `#[cfg(target_os =
  "linux")]`. Under /tmp/grove-s1208-si-unit-*, `Vault ` and `Vault` are both present.
  - Exact `Vault ` and exact `Vault` each open themselves, and typed `Vault ` opens `Vault`.
  - An exact path is not trimmed.
  - After `Vault ` is renamed, an exact open of it is refused ("not a folder: .../Vault ")
    instead of opening `Vault`.
- `open_vault_trims_a_typed_path_and_refuses_a_missing_exact_one` runs everywhere. On Windows
  it uses the temp dir, and it has no trailing-space pair. It covers a padded typed path, and an
  exact path that is relative, a file, or blank.

### Tests added

- test-s1208-si.mjs, with real clicks and keys:
  - Browse to `.../Sib `, then Backspace and a typed space. The text is the same, but the row is
    the trimmed `.../Sib`, and Enter opens `Sib`.
  - An untouched Browse to `.../Sib ` opens `Sib ` exactly, beside `Sib`.
  - The switcher lists both, the open one checked. A click on `Sib` switches there and its check
    moves. A click on `Sib ` switches back to exactly that path.
  - Browse to `.../Gone `, the mock then treats it as removed (`mockRemoveFolder`), and Enter
    gives "Could not open vault." The prompt closes and `Sib ` stays open.
  - Browse to a name with a line break: the field cannot show it, but the row and Enter keep it,
    and that folder opens.
- The mock's `open_vault` follows the Rust command: it trims unless `exact`, and an exact path
  marked removed fails. The picked-folder set from r3 is gone, and the saved vault is read back
  as stored.
- vitest:
  - recentVaults.test.ts: siblings stay two entries, and they read back exactly.
  - vault.firstLaunch.test.ts: a browsed answer is opened with `exact`, and the last vault is
    opened exactly, trailing space and all.

### Results after the fixes

All runs but one went through gheavy, one job at a time. Logs are in
/tmp/grove-s1208-si-out (r10a–r10d). The exception is one `tsc --noEmit` that I ran directly
by mistake, before r10a. It was clean, and r10a's tsc in the gate was clean too.
- `cargo build --offline` (Linux, debug): 0 errors. The same 5 dead-code warnings as main.
- `cargo test --lib -- tests::every folder_dialog tests::open_vault smoke`: 15 passed, 1 ignored
  (the GTK test, unchanged in r4).
  - The first run failed in the new sibling test: my own wrong assertion (`Vault` plus a space
    is the `Vault ` folder). The assertion was fixed to `Vault ` plus a space, and the rerun
    passed.
  - The smoke tests drive `open_vault` through IPC with no `exact`, and pass unchanged.
- Windows: folder_dialog.rs checks with 0 errors in the scratch crate. The whole crate gives the
  same 24 errors as main, none in folder_dialog.rs, lib.rs or write_dispatch.rs.
- tsc: clean. vitest: 144 files, 2223 tests passed (3 new).
- test-s1208-si.mjs: 55 PASS (45 before, plus the 10 r4 checks).
  - The first run stopped at the old first-launch check, which still expected a plain string.
    It now expects `{ path, exact: true }`.
- Real app (`scripts/real-app-browse.sh`, private headless sway): 8 PASS, 0 FAIL
  (/tmp/grove-s1208-si-app.vK0EtC). Its Enter now opens the browsed folder with `exact`.
  - The first try did not start: port 1420 was taken by another session's Vite server, which I
    left alone. The job waited for the port to be free, then ran.
- Full suite (131 commands, one by one, r10a): 6 failed.
  - The 4 that fail on main (test-r27a, test-r27g, test-canvas-notes, test-math).
  - test-s1208-si, at the first-launch check above; it passed after the fix.
  - test-bases-card-links, whose flake is known. Its two failures this round stopped at check 87
    ("List embedded: a notice when the found note cannot be loaded"). In 4 more runs each,
    c4f2f6d failed 3 times (twice at that same check, once at the `scrollTo` step), and this
    branch passed all 4.

## Review r5 fixes

FIX_SI_r5 / REVIEW_SI_r5.md, against b4721760.

### Blocker 1: Create refuses a browsed parent the field cannot hold

- **Problem:** in Create, the name is typed after the browsed parent, and typing makes the path
  the field's text (r4). The one-line field had already dropped a line break from the parent.
  `Line\nBreak` became `LineBreak`, so the new vault could be made in that sibling.
- **Fix (the smaller of the two the review offered):** in Create, Browse refuses a folder whose
  path holds a line feed or a carriage return. Those are the characters a one-line input strips.
  - It refuses before anything is put in the field, with a notice: "That folder's name has a
    line break, which the path field cannot hold. Choose another folder, or rename it first."
  - The path stays as it was, and the keyboard is back in it.
- Keeping the native parent apart while the name is edited would need a mapping between the
  shown and the real prefix, and rules for edits inside the parent. A refusal is explicit and
  cannot pick a wrong folder.
- Open is unchanged: an untouched Browse result is sent exactly (r4), and nothing is typed after
  it.

### Blocker 2: the rollback has its own exact restore

- **Problem:** the switcher's adapter worked out whether it was restoring by comparing
  `folder === path`. A root ending in U+0085 (JavaScript's trim keeps it, Rust's drops it) could
  be opened by Browse, then asked for again as typed text. Rust then trimmed the forward open to
  the sibling. The rollback's string equalled the request's, so it went out typed too and could
  "restore" the sibling.
- **Fix:**
  - `VaultSwitchDeps` has an optional `restore(path)`. `restoreRoot` calls it for the old root
    (`vault()`, a path the backend gave back), and otherwise falls back to `open(root, false)` as
    before.
  - The switcher's adapters now live in `vaultOpeners(exact)`. `open` sends the request's own
    `exact`, and `restore` always sends `exact: true`. Nothing compares strings any more.
- **Tests:**
  - saveBarrier.test.ts: a switch whose request text equals the root (`...root\u0085`). The
    forward open answers the trimmed sibling, and a late edit forces the rollback. `restore` is
    called once with the exact root, `open` once, and `backendRoot()` ends as the exact root.
  - vaultSwitcher.openers.test.ts: a typed request then its restore send `[root, false]` then
    `[root, true]`. A browsed request and its restore are both exact. Create still calls
    `create_vault`.

### Should-fix 1: first launch asks again when the folder cannot be opened

- `Vault.open` now loops. If `open_vault` rejects the answer (for example a browsed folder
  removed before Enter, or a typed path that is not a folder), it asks again.
  - The suggested path is the one that failed. A notice gives the reason: "Could not open that
    folder (not a folder: ...). Choose another, or press Escape to start without a vault."
  - Escape or an empty Enter then starts with no vault, as before. Nothing escapes the startup
    await any more.
- The last vault at startup goes through the same loop: a last vault that fails now asks
  instead of stopping startup.
- `askFirstVault(suggested, problem)` shows `problem` as a notice over the prompt.
- **Tests** (vault.firstLaunch.test.ts):
  - A rejected first answer asks again, with the failed path and the error text, then opens the
    second answer.
  - A rejected answer followed by a dismissal resolves with no vault, without throwing.

### Should-fix 2: the Windows notes, qualified

r4's explanation holds for ordinary command replies over Tauri's custom-protocol IPC. Its limits:
- **IPC fallback:** Tauri falls back to `postMessage` IPC when the custom protocol fails
  (tauri's `scripts/ipc-protocol.js`). Replies then arrive by webview evaluation (`responder_eval`
  in `ipc/protocol.rs`). From a worker thread that goes through tao's proxy, so those replies wait
  for the chooser to close.
- **Commands that need the UI thread:** any command that has to run something on the main thread
  (a window operation, `run_on_main_thread`) waits too.
- **Grove's own peer handshakes** (vault switch, path barrier) are Tauri events with timeouts.
  For example, CONFIRM_ACK is answered by an event to the window whose chooser is open.
  - That event waits in tao's buffer, so the peer's operation can time out and report a failure,
    even though the event is delivered later.
- **How long:** as long as the user leaves the chooser open. There is no upper bound in Grove.
- **Not established:** nothing here was run on Windows, and in particular not with two windows.
  The owner and slot reasons for keeping the modal design stand, and the review accepts them.

### Should-fix 3: what exact mode means on Windows

- **What the shell gives:** the chooser's answer is `IShellItem::GetDisplayName(SIGDN_FILESYSPATH)`.
  That is an ordinary file-system path, with a drive or a UNC share and no `\\?\` prefix.
- **What Windows then does:** for such paths, Win32 removes a trailing dot or space from each
  name. A folder named `Vault ` or `Vault.`, which only `\\?\` paths can make, would resolve to
  `Vault`.
- **What exact mode guarantees now:** on Windows, an exact path with any name ending in a dot or
  a space is refused: "Grove cannot open a folder whose name ends in a dot or a space on Windows".
  - A verbatim `\\?\` path is exempt, since its names are kept as written.
  - Otherwise exact means as `PathBuf` gives it: absolute, a folder, and no trim or `~`. Grove
    does not try to preserve such names, so it never opens the sibling in their place.
  - Win32's other rules (`.` and `..`, device names) still apply. The chooser does not answer
    those.
- `win32_drops_a_trailing_dot_or_space` is a plain function, applied only under
  `cfg!(windows)`, so its test runs on Linux (`a_windows_name_ending_in_a_dot_or_space_is_seen`).
  It covers drive and UNC paths, a parent ending in a space, dot-folders, `.` and `..`, a
  verbatim path and a root.
- Typed paths on Windows are unchanged.

### Nit: the mock's limits

The browser test's mock checks how paths are carried, not the file system:
- An exact relative or file-like path succeeds in the mock. The Rust tests are what show real
  directory checks.
- Its removal set (`mockRemoveFolder`) is in memory, so it does not last across a reload.
- Its folders "exist" without disk checks, so siblings are simply two strings.
- The Rust fixture under /tmp/grove-s1208-si-unit-* is the evidence for a spaced folder that is
  gone while its sibling is present.

### Tests added in r5

- test-s1208-si.mjs, with real clicks and keys:
  - Create + Browse to `.../Line\nBreak` gives the notice, and the path stays empty and focused.
  - Then Browse first to `.../Plain `, type `New Vault` after the separator Browse added, and
    Enter. That creates and opens `.../Plain /New Vault`, inside the browsed parent, its trailing
    space kept.
- Rust `a_windows_name_ending_in_a_dot_or_space_is_seen`.
- vitest: the rollback test in saveBarrier.test.ts, vaultSwitcher.openers.test.ts (2 tests),
  and 2 first-launch retry tests.

### Results after the fixes

One gate job (r11a), logs in /tmp/grove-s1208-si-out/r11a. Every step ran inside it, one at a
time.
- `cargo build --offline` (Linux, debug): 0 errors. The same 5 dead-code warnings as main.
- `cargo test --lib -- tests::every folder_dialog tests::open_vault tests::a_windows_name smoke`:
  16 passed, 1 ignored (the GTK test, unchanged).
- Windows: folder_dialog.rs checks with 0 errors in the scratch crate. The whole crate gives the
  same 24 errors as main, none in folder_dialog.rs, lib.rs or write_dispatch.rs.
  - The new `cfg!(windows)` branch is in lib.rs, so it is type-checked there. It cannot run.
- tsc: clean.
- vitest: the four touched files gave 31 passed. The full run (in the suite) gave 145 files,
  2228 tests passed: 5 new, and 1 new file.
- test-s1208-si.mjs: 58 PASS (55 before, plus the 3 r5 Create checks).
- Real app (`scripts/real-app-browse.sh`, private headless sway): 8 PASS, 0 FAIL
  (/tmp/grove-s1208-si-app.pRf8VB).
- Full suite (131 commands, one by one): 127 passed. The 4 failures are the ones that fail on
  main: test-r27a (its status-bar check), test-r27g, test-canvas-notes and test-math.
  test-bases-card-links passed in this run.

## Review r6 fixes

FIX_SI_r6 / REVIEW_SI_r6.md, against 2918fda5.

### Blocker: the first-launch retry keeps a failed browsed path exact

- **Problem:** after an exact open failed (for example a browsed `Vault ` removed before Enter),
  the retry put the path back as plain text. A second, untouched Enter sent it typed, so the
  trimmed sibling `Vault` could open. A line break was lost the same way.
- **Fix:**
  - The retry loop is now `openFirstVault(asked, askFolder)` in vault.ts, used by `Vault.open`.
    It asks again with `askFolder(path, problem, exact)`.
  - `askFirstVault(suggested, problem, exact)` passes `exact` to the folder prompt. Its new
    option `exact` marks the starting text as a path the system chose, so it is kept as the
    Browse answer.
  - Every untouched Enter re-sends it exactly. Only a deliberate edit (typing, delete, paste,
    clear: r4's `onEdit`) makes the path typed.
- **Test** (test-s1208-si.mjs; the real prompt and the real loop over the mock's `open_vault`,
  with real keys):
  - Browse to `.../Line\nGone`, mark it gone, Enter. The prompt comes back with the reason and
    the row still holds the line break.
  - A second Enter: asked again, nothing opened. Escape: no vault.
  - Then `.../Vault `, gone: two untouched Enters open nothing. Backspace and a typed space make
    it typed, and only then does Enter open the sibling `.../Vault`.
- vault.firstLaunch.test.ts now also checks that the retry is asked with `exact: true`.

### Should-fix 1: a first launch with no vault starts empty

- **Problem:** dismissing the question left no vault in the backend. `Vault.open` still called
  `refreshFiles`, whose real `list_files` rejects with "no vault open", so the rest of startup
  never ran. That was already true for Cancel before SI.
- **Fix:** in Tauri, with no vault, `Vault.open` returns after the question: nothing is listed
  or watched. The rest of startup (main.ts after `vault.open`) then runs with an empty path. I
  read each step:
  - `settings.load` catches each failed read and uses defaults.
  - `importForeignSettings` returns, since the settings are not fresh after failed reads.
  - `restoreLayout` finds nothing saved for an empty path and no `Welcome` note.
  - `openDailyOnStartup` returns, since there is no vault path.
  - Manage vaults then opens or creates one, and the window reloads into it.
- **Tests** (vault.firstLaunch.test.ts), using the backend's own "no vault open" rejection for
  `list_files`, the link index and the change listener:
  - A dismissed first launch resolves with no vault. Nothing is listed or watched.
  - The dismissed retry test now rejects `list_files` the same way.
- **Not covered:** a real-app run of the whole vaultless startup. The real-app script's checks
  are pixels and config.json, and an empty window looks the same whether startup finished or
  not. I chose not to add a test-only startup marker.

### Should-fix 2: the Windows rule for Create parents, and folder names only

- **Create:** a browsed parent is refused on Windows when a folder name in it ends in a dot or a
  space, as Open's exact path is. `create_vault` gets the path typed, and that is fsutil.rs,
  round SF's file, so the check is in the prompt.
  - `createParentProblem(picked, windows)` holds both Create refusals (r5's line break, and now
    this one), with a notice for each.
  - `windowsDropsATrailingDotOrSpace` is the twin of lib.rs `win32_drops_a_trailing_dot_or_space`.
- **Folder names only:** both versions now skip a UNC path's host and share, which are its root.
  `\\server.example.com.\share\Vault` (a fully qualified host) is accepted, and drive roots and
  UNC share roots still work. A verbatim `\\?\` path is still exempt.
- **Tests:**
  - Rust `a_windows_name_ending_in_a_dot_or_space_is_seen`: the host-dot cases.
  - folderPrompt.test.ts:
    - `createParentProblem` on Linux: a line feed or carriage return is refused, and a trailing
      space or dot is kept.
    - `createParentProblem` on Windows: a dot or space name is refused, and ordinary paths,
      `C:\` and a share root pass.
    - The UNC host, verbatim, `.` and `..` cases.
  - This runs on Linux; the Windows wiring is the `onWindows` default.

### Should-fix 3: a vault root must be named exactly by its text

- **Problem:** the backend names its root as text (`VaultInfo`, config.json), from the canonical
  path, lossily. A Unicode link to a folder whose name is not Unicode became a
  replacement-character spelling. If a folder existed under that spelling, an exact restore or
  reopen would find it and report success.
- **Fix:** `install_vault` (open and create) first checks `root_named_exactly`, in lib.rs. The
  canonical path must be valid Unicode, or the open is refused before anything is installed:
  "Grove cannot open a folder whose path is not valid Unicode".
  - Before this, such a vault opened under a lossy name. A path typed in the app is Unicode, so
    only a link could reach one.
  - For Create, `create_vault_dir` (fsutil.rs, round SF's) runs first, so a refused create can
    leave its new empty folder behind.
- **Test:** `a_root_that_is_not_unicode_is_refused_before_it_is_installed`, Linux only, under
  /tmp/grove-s1208-si-unit-lossy-*:
  - A folder named with byte `0xff`, a sibling named with U+FFFD, and a Unicode link to the
    first.
  - The link and the folder are refused. The U+FFFD folder and the parent are accepted.

### Nit: a blocked retry still says why

`askFirstVault` shows the failure notice even when another modal stops the prompt from showing.
The answer is then null (no vault), as before.

### Results after the fixes

Gate jobs r12a–r12c, one at a time; logs are in /tmp/grove-s1208-si-out.
- `cargo build --offline` (Linux, debug): 0 errors. The same 5 dead-code warnings as main.
- `cargo test --lib -- tests::every folder_dialog tests::open_vault tests::a_windows_name
  tests::a_root_that smoke`: 17 passed, 1 ignored (the GTK test, unchanged).
- Windows: folder_dialog.rs checks with 0 errors in the scratch crate. The whole crate gives the
  same 24 errors as main, none in folder_dialog.rs, lib.rs or write_dispatch.rs.
- tsc: clean.
- vitest: vault.firstLaunch.test.ts and folderPrompt.test.ts gave 15 passed. The full run gave
  145 files, 2231 tests passed (3 new).
- test-s1208-si.mjs: 65 PASS (58 before, plus 7 r6 checks).
  - The first r6 run failed at the second retry round: its Browse click landed on the first
    round's notices, which sit over the top right for 6 s.
  - The test now waits for notices to go, as a user would, and checks that Browse filled the
    path before going on.
- Real app (`scripts/real-app-browse.sh`, private headless sway): 8 PASS, 0 FAIL
  (/tmp/grove-s1208-si-app.bRnxaG). This build has the Unicode-root guard, which an ordinary
  folder passes. The first try waited, because another session's Vite server held port 1420.
- Full suite (131 commands, one by one, r12a): 7 failed.
  - The 4 that fail on main.
  - test-s1208-si, at the notice overlap above; it passed after the fix.
  - test-bases-card-links, the known flake, at check 87 again.
  - test-math-typing ("the first command, \frac, is picked"). It passed 3 of 3 on this branch and
    3 of 3 on c4f2f6d right after (r12b), so it was a one-off. r6 changes nothing it touches.

## Review r7 fixes

FIX_SI_r7 / REVIEW_SI_r7.md, against 25555800.

### Blocker: settings changed with no vault no longer stop the first vault

- **Problem:** in a window with no vault, the backend refuses every vault-scoped read and write
  ("no vault open"). A changed setting (a hotkey, say) was kept as a failed save and retried.
  Open and Create both need every save done first, so the switch was refused with the
  pending-save notice for the rest of the session.
  - The same edit could also have been handed off or retried into the vault opened next.
  - In a window with no vault, settings read failures leave the store in Obsidian mode. An
    Obsidian-shared key (`app.json`'s `showLineNumber`) therefore went to the durable `.obsidian`
    record, kept in localStorage under the vault "". That did not block the switch, but it left
    the record behind.
  - A `.grove`-only file (`file-recovery.json`, and `hotkeys.json` as the review found) kept a
    failed save, and that is what blocked the switch.
- **Fix: explicit in-memory settings for a window with no vault.**
  - main.ts calls `keepSettingsInMemory(tell)` (vaultWrite.ts) when a Tauri window starts with no
    vault. From then on, the write layer that the settings store uses never sends, retries,
    records or hands off a settings change:
    - `writeVaultConfig` answers "sent".
    - `stageObsidianEdits` records nothing.
    - `commitObsidianLane` answers ok.
  - The store sees each change as saved. It keeps the value in memory and applies it to the
    window, and nothing is left pending, so the switch's flush succeeds.
  - Nothing can reach the vault opened next: the mode lasts for the page, and opening a vault
    reloads it.
  - **Not silent:** the first change shows "No vault is open, so this setting applies to this
    window only and is not saved. Settings are kept in a vault: open or create one from the vault
    menu at the bottom of the sidebar."
  - The settings store and UI (round SH's files) are unchanged. The mode lives in the write layer
    they already call.
- **Why not the alternatives:**
  - Writing the change into the next vault would overwrite that vault's own settings file.
  - Making settings read-only would need changes in round SH's settings UI. The one shared gate
    (`editsFrozen`) also stops every command and hotkey.
- **Tests** (src/vaultless.test.ts: the real settings store, write layer and vault switch,
  against a backend that refuses vault reads and writes until it has a vault):
  - In-memory mode, then an Obsidian-shared key, a `.grove`-only file and a hotkey changed, then
    Open: the switch succeeds and reloads. The notice is said once. `write_config` is never called, before or after the open.
    The value stays in memory, and nothing in storage holds the change.
  - The same with Create.
  - The control: a `.grove`-only change without the in-memory mode refuses the switch with
    "Could not open vault...". That is the reported blocker.
    - My first version of this control changed only an Obsidian-shared key. That switch went
      through, for the reason above, so the test was wrong. It now changes `file-recovery.json`.
- Not covered by a real-app run, for the same reason as r6's vaultless start.

### Should-fix 1: the retry's reason is inside the prompt, under its row

- **Problem:** each failed Enter added a 6 s notice above the prompt. The notices piled up over
  Browse, so a click meant for Browse dismissed one.
- **Fix:** the folder prompt takes `problem` and shows it as its row's note, the same muted line
  other prompts use for a folder.
  - It is cleared by any edit or a successful Browse, and a cancelled Browse keeps it.
  - `askFirstVault` uses it and raises no notice. Only a prompt blocked by another modal still
    gives the reason as a notice (r6's nit).
- **Test** (test-s1208-si.mjs, real clicks and keys, the real loop):
  - After a gone `Line\nGone`, the reason is under the row and in no notice, and a second Enter
    adds none.
  - Then Browse, clicked at once while the reason shows, picks `.../Picked`, and the reason goes.
    Enter opens it.
  - The trailing-space round and Escape round are as before. The wait for notices to clear is
    gone.

### Should-fix 2: one resolution, checked, is the one installed

- `install_vault` resolves the path once (`unicode_root`: canonical, and refused if not valid
  Unicode). It passes that path to `Vault::open`.
- `Vault::open` (vault.rs, round SF's) resolves it again. If a link changed in between and the
  result differs, the open is refused before the root is remembered, named or installed: "the
  folder changed while it was being opened".
- `Vault::open`'s own startup recovery has already run in that case. Running the check inside it
  would need vault.rs, which is round SF's.
- **Create** checks the new folder's real parent the same way before `create_vault_dir` makes the
  folder, so a Unicode link to a non-Unicode parent is refused with nothing left behind. A link
  swapped between that check and the mkdir is still possible, and is the same narrow race as
  above.
- **Tests:**
  - smoke.rs `a_unicode_link_to_a_folder_that_is_not_unicode_is_not_opened_or_created_in` uses
    the real IPC commands. `create_vault` was added to the smoke command list for it.
    - `open_vault` refuses the link, exact and typed.
    - `create_vault` refuses `<link>/New`, and no `New` appears in the real folder.
    - config.json is not written and no vault is installed.
    - A Unicode folder beside it opens.
  - The direct `unicode_root` test is kept: a U+FFFD folder and the parent pass.

### Nit: a refused Browse says why

- `chooserProblem` turns the backend's refusal into a short cause:
  - A non-Unicode name: "That folder's name is not valid Unicode, so Grove cannot open it.
    Rename it, or choose another folder." The backend's text no longer says to type the path,
    which cannot work for such a name.
  - A chooser already open in another window: "A folder chooser is already open in another Grove
    window. Finish with that one first."
  - Anything else keeps "Could not open the folder chooser. Type the folder path instead."
- Test: folderPrompt.test.ts.

### Results after the fixes

Gate jobs r13a and r13b, one at a time; logs are in /tmp/grove-s1208-si-out.
- `cargo build --offline` (Linux, debug): 0 errors. The same 5 dead-code warnings as main.
- `cargo test --lib -- tests::every folder_dialog tests::open_vault tests::a_windows_name
  tests::a_root_that smoke`: 18 passed, 1 ignored (the GTK test, unchanged). That includes the
  new smoke test through the real `open_vault` and `create_vault`.
- Windows: folder_dialog.rs checks with 0 errors in the scratch crate. The whole crate gives the
  same 24 errors as main, none in folder_dialog.rs, lib.rs, smoke.rs or write_dispatch.rs.
- tsc: clean.
- vitest:
  - In r13a, the new control test failed: it changed only an Obsidian-shared key, which does not
    block (see the blocker).
  - With the control changing a `.grove`-only file, r13b gave vaultless.test.ts 3 passed. The
    full run gave 146 files, 2235 tests passed (4 new and 1 new file).
- test-s1208-si.mjs: 67 PASS (65 before; the retry block now checks the in-prompt reason and an
  immediate Browse, and has an Escape round).
- Real app (`scripts/real-app-browse.sh`, private headless sway): 8 PASS, 0 FAIL
  (/tmp/grove-s1208-si-app.xjNrhn).
- Full suite (131 commands, one by one, r13a): 6 failed.
  - The 4 that fail on main.
  - `vitest run`, at that control test; it passed after the fix in r13b.
  - test-bases-card-links, the known flake. It passed in r13b.

## Review r8 fixes

FIX_SI_r8 / REVIEW_SI_r8.md, against 2ad2b671.

### Should-fix 1: the Unicode check is part of the open, before recovery

- **Problem:** r7 resolved and checked the root in `install_vault`, then `Vault::open` resolved it
  again. If the path or an ancestor was swapped for a link in between, the open swept temp files
  and recovered set-aside notes in the second target. It also scanned that target before the
  comparison refused it.
- **Fix, in vault.rs (round SF's file, one check):** `Vault::open` refuses a canonical root that
  is not valid Unicode right after its own `canonicalize`, before `sweep_temps`,
  `recover_asides` and `Index::scan`.
  - That one resolution is then used for the sweep, recovery, scan and installation.
  - `install_vault` no longer resolves or compares anything of its own. r7's "the folder changed
    while it was being opened" refusal is gone.
  - Linux behavior is otherwise the same: every Unicode root opens as before. On Windows,
    `to_str` fails only for unpaired surrogates, which the backend could not name either.
- **Tests:**
  - lib.rs `a_root_that_is_not_unicode_is_refused_before_it_is_installed`: `Vault::open` itself
    refuses the Unicode link to `Odd\xff` and opens the U+FFFD folder.
  - smoke.rs (real IPC): a dead Grove temp file in the non-Unicode folder survives the refused
    opens, so nothing was swept.
- **Left:** a path swapped after this one resolution still affects the later file operations, as
  it does for every vault path. Closing that would need directory handles throughout vault.rs
  and fsutil.rs.

### Should-fix 2: Create makes the folder in the checked parent

- `create_vault` now uses `new_vault_dir` (lib.rs) instead of `fsutil::create_vault_dir`. It
  resolves the parent once with `unicode_root` and makes `<checked parent>/<name>`, so mkdir
  never looks up the typed spelling again.
- The refusals keep the old messages: "empty path", "parent is not a folder: …" and "already
  exists: …". "Already exists" also covers a dangling link with that name.
- `fsutil::create_vault_dir` (round SF's) is left as it is and is used only by its own tests now.
- **Test:** lib.rs `a_root_that_is_created_through_a_link_is_made_in_the_checked_parent`.
  - Create through `Alias/New` makes `Real/New` and returns that path.
  - The refusals: already exists, missing parent, and an empty path.
  - The smoke test's stable non-Unicode alias is still refused with no folder left behind.

### Nit: the retry reason wraps

- The folder prompt marks its reason `folder-prompt-problem`. prompt.css lets that note wrap
  (`white-space: normal; overflow-wrap: anywhere`), instead of the one-line ellipsis rule other
  notes keep.
- The doc comments on `askFirstVault` and `problem` no longer describe a notice over the prompt.
- **Test** (test-s1208-si.mjs): the whole reason is in view inside the prompt's results, with no
  horizontal overflow, at the test's 1280 px width. A control run with the wrap rule removed
  fails that check.

### Results after the fixes

Gate jobs r14a and r14b, one at a time; logs are in /tmp/grove-s1208-si-out.
- `cargo build --offline` (Linux, debug): 0 errors and 6 dead-code warnings. The new one is
  `fsutil::create_vault_dir`, which Create no longer calls. It is round SF's file, so I left the
  function in place for SF to keep or remove.
- `cargo test --lib -- tests::every folder_dialog tests::open_vault tests::a_windows_name
  tests::a_root_that smoke`: 19 passed, 1 ignored (the GTK test, unchanged).
- Windows: folder_dialog.rs checks with 0 errors in the scratch crate. The whole crate gives the
  same 24 errors as main, none in the files changed here.
- tsc: clean. vitest: 146 files, 2235 tests passed.
- test-s1208-si.mjs: 68 PASS. The new check is the whole reason in view.
  - The control run, with the wrap rule removed from prompt.css, stopped at that check, then the
    rule was restored.
- Real app (`scripts/real-app-browse.sh`, private headless sway): 8 PASS, 0 FAIL
  (/tmp/grove-s1208-si-app.iC3uck).
- Full suite (131 commands, one by one, r14a): 5 failed.
  - The 4 that fail on main.
  - `npm run test:fixes` (test-round19-fixes.mjs), in the shared browser start ("scratch mock
    vault loaded") before any of its own checks. It passed 3 of 3 right after (r14b, 92 PASS
    each), so it was a one-off.

## Review r9 fixes

FIX_SI_r9 / REVIEW_SI_r9.md, against 08b6aad7.

### Blocker: Create joins only a single folder name to the checked parent

- **Problem:** r8 joined the new folder's last part to the checked parent. On Windows the last
  part of `C:\Vaults\D:New` is `D:New`, and `PathBuf::join` with a drive-prefixed path replaces
  the parent. Create could then make, and install, a folder relative to the current directory on
  D:.
- **Fix:** `one_folder_name` (lib.rs) accepts the name only if, parsed on its own, it is exactly
  one `Component::Normal` equal to itself. It refuses:
  - a separator;
  - a drive or UNC prefix (`D:New`, `D:`, `\\server\share`, `\\?\C:\New`);
  - a root (`\New`);
  - `.`, `..` and the empty name.
- The check runs on every platform, before the parent is resolved or anything is made. The
  refusal is "not a folder name: D:New". On Linux, `D:New` is an ordinary name and is still
  accepted.
- **Test:** lib.rs `a_new_folder_name_is_one_name_on_its_own`. Its `#[cfg(windows)]` cases hold
  the drive-relative and prefixed names.
  - It runs on Linux.
  - For Windows, the function and test are copied into a scratch crate
    (/tmp/grove-s1208-si-wincheck-name, by /tmp/grove-s1208-si-out/extract-name.py), which
    passes `cargo check --tests --target x86_64-pc-windows-msvc`.
  - It is compiled for Windows, not run: there is no Windows linker here, and I installed none.
  - That `D:New` is a prefixed path on Windows is std's documented `Path` parsing.

### Should-fix: a replaced parent or new folder is refused before it is installed

- **Create, after mkdir:** `made_in` resolves the folder just made and requires its real parent to
  be the checked parent, under the same name. Otherwise Create is refused: "the folder changed
  while it was being created; Grove made the empty folder <where it really is> and opened
  nothing".
  - The folder is left where it was made, empty, and named in the message. Deleting it would go
    through the path again, and a second replacement could point that delete at a folder of the
    user's.
- **Create, before install:** `install_vault` takes `made`. For Create, the root `Vault::open`
  resolves must be the folder's real path from `made_in`. Otherwise nothing is remembered or
  installed: "the new folder … changed before it was opened".
  - Open passes `made = false`: it has only one resolution, the one inside `Vault::open`, so
    there is nothing to compare it with.
- **Test:** lib.rs `a_root_that_moved_while_it_was_created_is_refused` does the race in sequence.
  - It checks `Here`, replaces `Here` with a link to `Other`, then makes `New` through the checked
    path.
  - `made_in` refuses it, names `Other/New`, and leaves the folder there.
  - A parent that stayed is accepted.
  - The `made` check before install is not covered by a test: it needs a replacement between
    two lines of one function.
- Normal behavior is unchanged: the existing create and open tests pass as before.
- **What remains, and why:** these are path checks after the fact. A parent or vault replaced
  between a check and the file operation after it still has that operation run in the
  replacement.
  - For Create: between `made_in` and `Vault::open`, the open's sweep and recovery can run in the
    replacement before the `made` check refuses it. They do nothing in a fresh empty folder, but
    a replacement could hold Grove temp files or set-aside notes.
  - For Open: after `Vault::open`'s one resolution, the sweep, recovery and scan can run in a
    replacement of that canonical path or an ancestor.
  - A full guarantee needs every one of those operations anchored to a directory handle opened
    once (openat-style). That means rewriting `sweep_temps`, `recover_asides`, `Index::scan` and
    the note I/O in fsutil.rs and vault.rs, which are round SF's files, and the Windows
    equivalents. It is not small or safe here.
  - A link swapped into the canonical path needs someone who can already write to the folders
    concerned, and it happens in the moments while the vault is being opened.

### Nit

- `fsutil::create_vault_dir` is now used only by its own tests. That is the sixth dead-code
  warning. It is round SF's file, so I left the function in place, and it is not deleted here.
  SF can remove it, or point its tests at `new_vault_dir`.
- The doc comment about a Unicode link to a non-Unicode folder is back on
  `a_root_that_is_not_unicode_is_refused_before_it_is_installed`.
- `install_vault` gained the `made` argument, so its two callers in src/tests/queue_exit.rs
  pass `false`. That is the only change there.

### Results after the fixes

Gate jobs r15a, r15b and r15c, one at a time; logs are in /tmp/grove-s1208-si-out.
- `cargo build --offline` (Linux, debug): 0 errors and 6 dead-code warnings, as after r8 (see the
  nit).
- `cargo test --lib`:
  - In r15a, the test build failed because I missed the two `install_vault` callers in
    queue_exit.rs.
  - Once fixed (r15b), `tests::every folder_dialog tests::open_vault tests::a_windows_name
    tests::a_root_that tests::a_new_folder smoke` gave 22 passed and 1 ignored (the GTK test),
    and `queue_exit` gave 6 passed.
- Windows:
  - folder_dialog.rs: 0 errors in its scratch crate.
  - `one_folder_name` and its test: `cargo check --tests` for x86_64-pc-windows-msvc passes in
    /tmp/grove-s1208-si-wincheck-name. That is compiled, not run (no Windows linker here).
  - The whole crate gives the same 24 errors as main, none in the files changed here.
- tsc: clean.
- vitest:
  - Full run (r15a and r15b): 2234 of 2235 passed. Both times the failure was
    `src/bases/edge.test.ts > sorts 10,000 rows inside the 50ms ceiling` (54.6 ms in r15a). It is
    a timing ceiling in Bases code that this round does not touch.
  - Run alone, 3 times, it passed every time (r15c, the branch tree).
  - My base comparison was not made: the c4f2f6d export at /tmp/grove-s1208-si-old is gone, so
    its 3 runs also ran in the branch tree, and passed.
  - The four new-file runs (vaultless, firstLaunch, folderPrompt, saveBarrier): 37 passed.
- test-s1208-si.mjs: 68 PASS.
- Real app (`scripts/real-app-browse.sh`, private headless sway): 8 PASS, 0 FAIL
  (/tmp/grove-s1208-si-app.venf3a).
- Full suite (131 commands, one by one, r15a): 7 failed.
  - The 4 that fail on main.
  - `vitest run` (the sort-timing test above).
  - test-math-typing and test-bases-card-links. Both passed when run again in r15b (64 and 112
    PASS).

## Review r10 fixes

FIX_SI_r10 / REVIEW_SI_r10.md, against e95b96ec.

### Blocker: a swapped new folder is refused before its target is touched

- **Problem:** r9 compared Create's opened root with the folder it made only after `Vault::open`
  returned. By then, if the new folder had become a link to an existing vault, the open had already
  swept dead temp files and recovered set-aside notes in that vault.
- **Fix, in vault.rs (round SF's file):** a new `Vault::open_expecting(root, expect)`. `open(root)`
  is now `open_expecting(root, None)`, so every other caller and ordinary Open behave as before.
  - With `expect`, the open refuses a root whose one resolution is not `expect`. The check sits
    right after the Unicode check, before `sweep_temps`, `recover_asides` and the scan: "the new
    folder <made> now resolves to <where>; nothing was opened".
  - `install_vault` passes `expect` only for Create, as the real path `made_in` returned. r9's
    comparison after the open is gone.
  - No extra resolution and no directory handles. A swap after this one resolution is still the
    remaining race described under Review r9 fixes.
- **Test:** lib.rs `a_new_folder_swapped_for_a_link_is_refused_before_its_target_is_touched`,
  through the real `install_vault` with `made = true`.
  - The made folder is already a link to `Existing`. `Existing` holds a dead Grove temp file and a
    set-aside note: this machine's tag, a seal that is not its bytes, and a dead pid.
  - The open is refused, naming `Existing`. Both files survive, `Note.md` is not restored, and
    nothing is installed or remembered.
  - The control opens `Existing` plainly: the temp is swept and `Note.md` comes back. So these
    are fixtures the open does act on.

### Should-fix: Manage vaults says why a switch was refused

- `useVault`'s notice is now `switchProblem(message, err)` (vaultSwitcher.ts): "Could not create
  vault: <the backend's reason>." Only "Could not create vault." remains when there is no reason
  (the pending-save refusals pass none).
- `made_in` now says only where the path resolves, since a link swapped in after mkdir can point
  at a folder that was already there:
  - "the folder changed while it was being created: <requested> now resolves to <where>; a folder
    may have been left at either; nothing was opened".
  - If the path cannot be resolved after mkdir: "<requested> was made but cannot be found again
    (<error>); a folder may have been left there; nothing was opened".
- **Tests:**
  - vaultSwitcher.openers.test.ts covers `switchProblem`.
  - test-s1208-si.mjs uses real keys: after creating `Fresh SI`, Manage vaults → Create new
    vault..., the same path typed, Enter. The notice reads "Could not create vault: already
    exists: /tmp/grove-s1208-si-place2/Fresh SI." and the vault stays.
  - The resolves-to messages cannot be reached in the browser mock. Their text is checked in the
    Rust tests (`made_in`, and the swapped-link test above).

### Should-fix: a path ending in `.` makes nothing

- `Path` drops a last `.`, so r9 turned `/parent/New/.` into parent `/parent` and name `New`, and
  made `New`. A direct mkdir of that path fails.
- `ends_in_dot` looks at the path as written, with trailing separators removed: `/` on all
  systems, plus `\` on Windows. If the last part is `.`, Create refuses before anything else: "not
  a folder name: the path ends in ".": …".
  - `New/` is still the ordinary `New`.
  - `New/./` is refused as well, since a direct mkdir of it fails too.
- **Test:** smoke.rs, through the real `create_vault`. `<plain>/New/.` and `<plain>/New/./` are
  refused and make nothing. `<plain>/New/` makes `New`.

### Nit

- The comment on `new_vault_dir` now says that a refusal before mkdir (the path or its parent)
  leaves no folder behind. A refusal by `made_in` after mkdir can leave the folder it made.

### Results after the fixes

Gate job r16a, one job; logs are in /tmp/grove-s1208-si-out/r16a.
- `cargo build --offline` (Linux, debug): 0 errors and 6 dead-code warnings, the same as after r9.
- `cargo test --lib -- tests::every folder_dialog tests::open_vault tests::a_windows_name
  tests::a_root_that tests::a_new_folder smoke queue_exit`: 29 passed, 1 ignored (the GTK test).
  - That includes the swapped-link test, and the smoke test with its `.` cases.
- Windows: folder_dialog.rs and `one_folder_name` compile in their scratch crates, with 0
  errors. The whole crate gives the same 24 errors as main, none in the files changed here.
- tsc: clean.
- vitest:
  - The five SI files: 40 passed.
  - Full run: 146 files, 2236 tests passed. The Bases sort-timing test passed this time.
- test-s1208-si.mjs: 70 PASS. That includes "a refused Create shows why, and the vault stays".
- Real app (`scripts/real-app-browse.sh`, private headless sway): 8 PASS, 0 FAIL
  (/tmp/grove-s1208-si-app.7B9iOD).
- Full suite (131 commands, one by one): 4 failed, the 4 that fail on main.
