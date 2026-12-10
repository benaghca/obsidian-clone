# S1208 SF: Grove builds and runs on Windows

Branch `rebuild/s1208-sf` from main `dbcbdbf` (brief commit `4614a71`). Only `rebuild/app` is
touched: the Rust side (`src-tauri/src`) and a new `rebuild/app/WINDOWS.md`. No crate, no npm
package, no frontend file, no Cargo.toml / build.rs / tauri.conf.json change.

## Result

| check (through gheavy, `--offline --locked`) | before (`4614a71`) | after |
|---|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 24 lib errors, 36 lib+test errors ("cannot find `unix` in `os`" ...) | 0 errors |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` | build script stops: no `x86_64-w64-mingw32-windres` (see below) | 0 errors (with a scratch windres shim) |
| Linux `cargo test` | 341 passed, 0 failed, 7 ignored | 344 passed, 0 failed, 7 ignored: the same 348 names plus the 3 new tests; the same 7 ignored |
| full `npm test` (`test` + `posttest`, 127 commands) | page side byte-identical to the base (`git diff 4614a71 -- src scripts package.json index.html public` is empty) | 122 pass; 5 fail: the four that fail on main, and one timing flake that passes alone (below) |

Warnings left on Windows: five dead-code warnings for test-only helpers (`config_io::write`,
`index::file_map::ValueWalk`, `Vault::note_version` / `write_config`, `watch::coalesce`), the same
five Linux already prints (`cargo test` lib build, before and after). The Windows-only ones the
errors used to hide (clipboard tool code, `lockdown::main_frame_document_allowed`, two unused
imports, one unused test variable) are fixed.

### Tool-missing steps (not code errors)

- **msvc**: `embed-resource` finds no `rc.exe`/`llvm-rc` set up for MSVC on Linux, warns "GNU
  compiler is not supported for this target" and skips the resource (icon, version info). The
  check passes; the resource compile itself is not verified here.
- **gnu**: `tauri-winres` panics `NotAttempted("x86_64-w64-mingw32-windres")`. Nothing was
  installed. The gnu check was run with a scratch shim on `PATH`
  (`/tmp/grove-s1208-sf-shim/x86_64-w64-mingw32-windres`, outside the repo, not committed) that
  only creates the empty output file windres would write; `cargo check` never links, so this
  checks every line of Grove's own code for windows-gnu. The real `.rc` compile is not verified.
- Nothing was linked for Windows. `npx tauri build`, the MSI/NSIS bundling, and the app itself
  in WebView2 were not run.

### npm test

`npm test` stops at the first failure, so it ran in two gated jobs: `npm test` itself (the 40
commands up to and including `test-r27a`, 39 passed; `vitest run`: 141 files, 2204 tests passed), then the
remaining 72 `test` commands and the 15 of `posttest`, each run and recorded on its own
(`/tmp/grove-s1208-sf-scratch/chain.sh`): 83 passed, 4 failed.
- `test-r27a` ("status bar is a right-hand cluster", Chromium reports `flow-end`), `test-r27g`,
  `test-canvas-notes`, `test-math`: the four that fail on main (RU, RT and BV notes). `test-r27a`
  also failed rerun alone.
- `test-math-typing` ("Tab accepts the picked command while the list is open"): the math list's
  timing check noted in SA and SD. Rerun alone through the gate it passed (64 checks, exit 0).
No page, script or package file differs from the base, and the Rust crate is not used by these
scripts (they run against the Vite server and the mock backend), so these results are main's.

## What changed, per file

- `src/win.rs` (new, Windows only, `#[cfg(windows)] mod win` in lib.rs): plain `kernel32`
  declarations (std links kernel32 on every Windows target; no crate):
  `MoveFileExW` (rename that never replaces), `GetLocalTime`, `OpenProcess` +
  `GetExitCodeProcess` + `CloseHandle` (is a pid running), `GetFileInformationByHandle` (volume
  serial + file index: the `(dev, ino)` of Windows). Helpers: `move_noreplace`, `local_time`,
  `process_alive`, `file_id`, `same_file`, `open_folder`, `open_no_follow` (open with
  `FILE_FLAG_OPEN_REPARSE_POINT`; a symlink or junction is refused; a cloud placeholder or other
  non-link reparse point is reopened normally so OneDrive files still read), and `wide` (absolute
  path, `\\?\` added past 247 UTF-16 units as std does for its own calls).
- `src/fsutil.rs`: unix imports, `renameat2`/`localtime_r`, `struct Tm`, `AT_FDCWD` gated
  `#[cfg(unix)]`. Windows forms of `rename_with`, `flag_refused`, `local_stamp`, `machine_tag`'s
  source. New `process_alive` (Linux: the same `/proc/<pid>` test as before), `canonical`,
  `plain_windows_path`, `windows_unsafe_component`; `ignored_component` folds case on Windows.
- `src/history.rs`: the `openat` `Dir` gated `#[cfg(unix)]`; a Windows `Dir` (path + open
  handle), `Dir::anchor` for the drive/share a chain starts at, Windows `rename_at`, `ident`,
  `is_eloop`, `is_not_dir`; `is_absent_msg` also takes "(os error 3)" on Windows. `same_dir`
  moved unchanged into an impl block both share. Four symlink tests gated `#[cfg(unix)]`.
- `src/config_io.rs`: `PermissionsExt` and the `/proc` liveness tests gated; Windows copies no
  mode and asks `process_alive`. Four tests gated `#[cfg(unix)]`.
- `src/vault.rs`: unix imports and `O_NONBLOCK`/`O_NOFOLLOW` gated; Windows forms of
  `disk_version`, `open_note_for_save`, `open_regular`; root via `fsutil::canonical`;
  `rename_path` lets a case-only rename of the same file through on Windows. One test's unused
  variable silenced on Windows.
- `src/edit.rs`: `fsutil::canonical` instead of `canonicalize` (same on Linux).
- `src/clipboard.rs`: `Read`/`Command`/`Stdio` imports gated like the code that uses them;
  dead-code allowed off Linux (the tool code stays for the tests).
- `src/lockdown.rs`: `main_frame_document_allowed` dead-code allowed off Linux (only the
  WebKitGTK guard calls it outside tests).
- `src/lib.rs`: `#[cfg(windows)] mod win;`.
- `rebuild/app/WINDOWS.md` (new): prerequisites, steps, output paths, what is unverified, gaps.

Untouched and confirmed already right: `build.rs` (the `drmWaitVBlank` link arg is behind
`CARGO_CFG_TARGET_OS == "linux"`), `Cargo.toml` (`webkit2gtk`, `gtk` are
`cfg(target_os = "linux")` dependencies; no `libc` dependency exists, the Linux code declares
its own `extern "C"`), `main.rs` (`drmWaitVBlank` is `cfg(target_os = "linux")`; the
`windows_subsystem` attribute already hides the console in release), `frame_pacing` and `vblank`
(modules are `cfg(target_os = "linux")`), `lockdown` (WebKitGTK guard and spellchecker already
have non-Linux no-ops; `is_app_url`/`ipc_origin_allowed` already accept `http://tauri.localhost`),
`clipboard` (non-Linux branches already return `Ok(None)` / a refusal: the webview handles
paste), `icons/icon.ico` present, `tauri.conf.json` (CSP `connect-src` already has
`http://ipc.localhost`; `frame-src https: http: blob:` covers WebView2's `http://<scheme>.localhost`;
`bundle.targets: "all"` is MSI + NSIS on Windows, both downloaded by Tauri), `package.json`
(`build` is `tsc --noEmit && vite build`, fine in cmd and PowerShell; `beforeBuildCommand` is
`npm run build`), the page (`systemPath` already uses `\` when the vault path has one; shortcuts
use Ctrl off macOS; vault-relative paths from the backend are `/` on every OS because `rel_of`
joins components with `/`), the watcher (`notify` with `RecommendedWatcher`; Windows' separate
rename From/To events are already handled).

## Linux unchanged: the argument

Every Windows line is behind `#[cfg(windows)]`, `#[cfg(not(unix))]` or a `cfg!(windows)`
operand that is `false` on Linux and short-circuits before anything runs. Every Linux line that
moved kept its text and is behind `#[cfg(unix)]`. Three Linux code paths changed shape, not
result:
- `fsutil::process_alive(pid)` on Linux is `Path::new("/proc").join(pid.to_string()).exists()`,
  exactly the operand the two call sites had after `cfg!(target_os = "linux") &&` (true on Linux).
  `config_io` keeps its own `/proc` lines verbatim under `#[cfg(unix)]`.
- `fsutil::canonical(p)` on Linux is `p.canonicalize()` (the Windows `if` is compiled out).
- `machine_tag` builds the same iterator over the same three files and maps it the same way.
- `Dir::same_dir` moved, unchanged, into an `impl Dir` block both targets share.
New Linux-visible functions (`windows_unsafe_component`, `plain_windows_path`) are only called
on Windows or from tests. Linux test names and counts: see the table.

## Windows behavior per cfg split (Linux: unchanged)

| function | Linux (unchanged) | Windows |
|---|---|---|
| `fsutil::rename_with(NOREPLACE)` | `renameat2(RENAME_NOREPLACE)` | `MoveFileExW(from, to, 0)`: fails `AlreadyExists` if `to` exists; one step |
| `fsutil::rename_with(EXCHANGE)` | `renameat2(RENAME_EXCHANGE)` | refused with `ERROR_NOT_SUPPORTED` (50); callers take their "no RENAME_EXCHANGE" path |
| `fsutil::flag_refused` / `exchange_refused` | errno 22, 38, 95 | raw error 50 (only `rename_with`'s own refusal) |
| `fsutil::local_stamp` | `localtime_r` | `GetLocalTime` |
| `fsutil::machine_tag` | `/etc/machine-id`, dbus id, hostname | `%COMPUTERNAME%` |
| `fsutil::process_alive` | `/proc/<pid>` exists | `OpenProcess` + `GetExitCodeProcess == STILL_ACTIVE`; access denied or an error counts as running |
| `fsutil::ignored_component` | exact names | ASCII case folded (`.OBSIDIAN` is `.obsidian`) |
| `fsutil::normalize_rel` | as before | also refuses trailing dot/space, `* ? " < > |`, control chars, device names (`CON`, `NUL`, `COM0-9`, `LPT0-9`, `CONIN$`...) |
| `fsutil::canonical` | `canonicalize` | `canonicalize`, then `\\?\C:\…` → `C:\…`, `\\?\UNC\s\sh\…` → `\\s\sh\…` (other verbatim forms kept) |
| `history::open_chain` | from `/` by `openat` | from the drive/share root (`Dir::anchor`), each name opened no-follow |
| `history::Dir::open_path` | `openat(O_DIRECTORY)` | `CreateFile` with `FILE_FLAG_BACKUP_SEMANTICS` (follows, as the trusted anchor) |
| `Dir::open_dir_child` | `openat(O_DIRECTORY|O_NOFOLLOW)` | `open_no_follow(folder)`: link/junction → error 1921 (`is_eloop`), not a folder → 267 (`is_not_dir`) |
| `Dir::classify` | `openat(O_PATH|O_NOFOLLOW)` + fstat | `symlink_metadata` (links and junctions are `Symlink`) |
| `Dir::entries` | `read_dir(/proc/self/fd/N)` | `read_dir(path)` |
| `Dir::mkdir` / `unlink` | `mkdirat` / `unlinkat` | `create_dir` / `remove_file` or `remove_dir` by path |
| `Dir::rename_child` (`rename_at`) | `renameat` | `fs::rename` by path |
| `Dir::rename_noreplace` | `renameat2(NOREPLACE)`, else `linkat` + unlink | `MoveFileExW` without replace |
| `Dir::exchange` | `renameat2(EXCHANGE)`, `Ok(false)` if refused | always `Ok(false)` |
| `Dir::create_new` | `openat(O_CREAT|O_EXCL|O_NOFOLLOW)` | `create_new` (std opens it with `FILE_FLAG_OPEN_REPARSE_POINT`) |
| `Dir::open_file` | `openat(O_NONBLOCK|O_NOFOLLOW)` + regular-file check | `open_no_follow(file)` + regular-file check |
| `Dir::sync` | `fsync` the folder | no-op (Windows cannot flush a folder opened for reading; NTFS journals renames; files are flushed before rename) |
| `history::ident` | `(dev, ino)` | `win::file_id` (volume serial, file index) |
| `history::is_absent_msg` | "(os error 2)", "No such file" | also "(os error 3)" (path not found) |
| `config_io::read_in` mode / staged permissions | copies mode bits | none: a new file takes its folder's ACL |
| `config_io` kept-copy and temp liveness | `/proc/<pid>` | `fsutil::process_alive` |
| `vault::disk_version` | `dev`, `ino` from metadata | `dev = ino = 0`: a restore compares mtime and size |
| `vault::open_note_for_save` | `O_NONBLOCK` (FIFO) | plain open (Windows has no FIFO) |
| `vault::open_regular` | `O_NONBLOCK|O_NOFOLLOW` | `open_no_follow` |
| `vault::rename_path` | `to` existing is refused | same, unless `to` differs only in case and `win::same_file` says it is the same file: then renamed |
| `vault::file_id` (already split) | `(dev, ino)` | `None` (stamp only), as before this round |
| `edit::same_file` (already split) | dev/ino/ctime | size and mtime, as before this round |

What that means for a user on Windows:
- **Notes save** through `write_note_based`'s existing no-exchange path (`replace_moving_aside`,
  written for NFS/SMB): stage, move the note aside, check it, publish without replacing. A crash
  in between is recovered at the next open (`recover_asides`, now with a working machine tag and
  liveness test on Windows).
- **Existing `.obsidian` files are not replaced** (`config_io` needs an exchange): the write is
  `config-no-safe-replace`, which the page already handles (the setting applies and is kept in
  Grove; one notice). New `.obsidian` files and all `.grove` files save.
- **Restore of a File recovery snapshot over an existing note** (`write_note_expected`, uses
  `publish_exchange`) fails on Windows with the "not supported" error, as it does on Linux NFS.
- **Link safety**: a symlink or junction leading out of the vault is still refused: user paths go
  through `ensure_inside`, which canonicalizes (follows links and junctions) and compares with the
  canonical root; the settings and recovery stores open each name without following a link.

## Tests

New (run on Linux, pure functions, Windows-aware):
- `fsutil::tests::windows_unsafe_names_are_the_ones_windows_would_not_keep`
- `fsutil::tests::plain_windows_paths_drop_only_a_drive_or_share_verbatim_prefix`
- `fsutil::tests::hidden_folder_names_fold_case_only_on_windows` (asserts Linux keeps case)

Gated off for Windows (`#[cfg(unix)]`), and why:
- `fsutil::tests::a_no_replace_publish_receipt_describes_the_file_at_the_path`: compares inode
  and device through `MetadataExt`.
- `history::tests::nothing_is_written_through_a_symlink_or_inside_the_vault`,
  `symlinked_ancestors_are_not_followed_and_sentinels_stay`,
  `clear_removes_history_and_refuses_a_symlink`,
  `policy_reads_settings_and_does_not_follow_a_symlinked_grove`: make symlinks (privileged on
  Windows).
- `config_io::tests::an_obsidian_write_lands_only_on_the_text_it_was_merged_onto` (mode bits,
  and it replaces an existing `.obsidian` file, which needs an exchange),
  `a_write_or_confirmation_at_an_older_version_is_refused_and_a_confirmation_writes_nothing`
  (inode), `a_write_removes_only_its_own_dead_temps_through_the_folder_handle` and
  `links_are_refused_in_either_folder_wherever_they_point` (symlinks).
- Already gated before this round: the vault, edit, watch and fsutil symlink/mode/FIFO tests.

Not run on Windows, so unknown there: every Rust test. Many tests assume Linux file system
behavior beyond what is gated (RENAME_EXCHANGE in vault and history tests, errno numbers in
injected faults, `/proc/mounts` in `edit_fuzz`, `/proc/self/status` in `index::bench`); they
compile for Windows but would need work before `cargo test` passes there.

Windows lines that were never executed: all of `win.rs`, and every `#[cfg(windows)]` branch
listed in the table above. They were type-checked for both Windows targets and read by hand.

## Known gaps

- Not built, linked, bundled or run on Windows. The icon/version resource compile was skipped
  (msvc) or shimmed (gnu).
- Existing `.obsidian` settings files are not rewritten on Windows (no atomic exchange; by
  design of `config_io`). A Windows exchange would need `ReplaceFileW` semantics checked
  against `config_io`'s guarantees; left alone.
- Snapshot restore over an existing note is refused on Windows (needs a no-exchange path like
  `replace_moving_aside`).
- PDFs: the built-in viewer needs the WebKitGTK main-frame hook; on Windows the page shows its
  existing "viewer unavailable" fallback. A WebView2 guard needs `webview2-com`, not a direct
  dependency.
- The recovery and settings stores on Windows walk by path, one name at a time, checking each
  for a link; a folder swapped for a junction between that check and the next call is a race
  `openat` closes on Linux. The stores sit in the user's own AppData and vault.
- A folder on the way to the app config dir that is itself a junction (some managed PCs move
  `C:\Users`) makes File recovery refuse to run ("refused to follow a symlink"), as a symlinked
  ancestor does on Linux.
- `dev`/`ino` are 0 in `DiskVersion` on Windows (std has no stable file index in `Metadata`).
- A save over a note another program holds open without delete sharing (some editors, a
  virus scanner mid-scan) can fail with "Access is denied" (Windows refuses to rename over a file
  open that way). Not reproduced here.
- `keep_as_copy` and two vault callers also treat raw error 17 as "taken"; on Windows 17 is
  `ERROR_NOT_SAME_DEVICE`, which these same-folder moves do not produce.
- `clippy` was not run: no current round runs it.

## Line counts

Code commit against the base (`git diff --numstat 4614a71`):

| file | + | - |
|---|---|---|
| `src-tauri/src/win.rs` (new) | 161 | 0 |
| `src-tauri/src/history.rs` | 192 | 13 |
| `src-tauri/src/fsutil.rs` (of which the 3 new tests: 44) | 149 | 9 |
| `src-tauri/src/vault.rs` | 27 | 2 |
| `src-tauri/src/config_io.rs` | 20 | 0 |
| `src-tauri/src/clipboard.rs` | 5 | 0 |
| `src-tauri/src/lib.rs` | 3 | 0 |
| `src-tauri/src/edit.rs` | 1 | 2 |
| `src-tauri/src/lockdown.rs` | 1 | 0 |
| `rebuild/app/WINDOWS.md` (new) | 68 | 0 |
| **total** | **627** | **26** |

Net +601 lines (Rust +533, of which 58 are `#[cfg(unix)]` attribute lines on existing
items; docs +68), plus this notes file.
