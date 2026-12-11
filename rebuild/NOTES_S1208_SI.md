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
  - It runs on a `folder-chooser` thread of its own: COM single-threaded apartment, initialised and
    released around the call.
  - Cancel (`ERROR_CANCELLED`) answers `None`. The start folder is set with
    `SHCreateItemFromParsingName` + `SetFolder` when that folder exists.
  - It uses the `windows` crate. Tauri, tao and wry already build it on Windows: 0.62.2 in
    Cargo.lock.
  - It is now named directly in `[target.'cfg(windows)'.dependencies]`, with only
    `Win32_Foundation`, `Win32_System_Com`, `Win32_System_Threading`, `Win32_UI_Shell`,
    `Win32_UI_Shell_Common` and `Win32_UI_WindowsAndMessaging` (the last two added in review r2).
    All six are already on in the Windows build (tao and wry turn them on): checked with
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
  - `cargo test --lib -- tests::every folder_dialog`: 11 passed after review r2 (r1 added two
    folder_dialog tests, r2 five more). These include
    `every_command_is_in_build_manifest_and_default_capability`, which covers `pick_folder` in
    build.rs and the capability.
  - Windows: the function `windows_pick`, verbatim, checks with 0 errors for
    `x86_64-pc-windows-msvc` against `windows` 0.62.2 in a scratch crate.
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

Against c4f2f6d, after review r2 (notes and brief left out): +1256 −32, net **+1224**. After r1
it was net +969, and before r1 net +745.
- App code: net +238. That is folderPrompt.ts 152, prompt.ts +47, prompt.css 36, api.ts 6,
  vault.ts +2, main.ts +1, and vaultSwitcher.ts −6 (the old `askPath` is gone). The mock is +19.
- Rust and config: net +440. That is folder_dialog.rs 422 (126 of them its tests), lib.rs 9,
  Cargo.toml 6, build.rs 1, capability +1 and Cargo.lock 1. The generated permission file is +11.
- Tests and scripts: +516. That is test-s1208-si.mjs 247, real-app-browse.sh 142, and two vitest
  files 127.

## Known gaps

- **The Windows dialog is compile-checked, not run.** No Windows machine or VM is available.
  - folder_dialog.rs itself (only its `//!` lines dropped) is checked against the real `windows`
    0.62.2 crate for `x86_64-pc-windows-msvc`, in a scratch crate (/tmp/grove-s1208-si-wincheck)
    with a small stand-in for the Tauri items it uses (`WebviewWindow::hwnd`,
    `on_window_event`, `WindowEvent`, `spawn_blocking`). The real Tauri calls are type-checked
    in the whole-crate check.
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
