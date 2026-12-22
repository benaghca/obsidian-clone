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
  handle; since r1 the handle only), `Dir::anchor` for the drive/share a chain starts at, Windows `rename_at`, `ident`,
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
| `fsutil::canonical` | `canonicalize` | `canonicalize`, then `\\?\C:\…` → `C:\…`, `\\?\UNC\s\sh\…` → `\\s\sh\…` only where lossless (r1: no trailing dot/space or device name, under 248 units); other verbatim forms kept |
| `history::open_chain` | from `/` by `openat` | from the drive/share root (`Dir::anchor`), each name opened no-follow relative to the handle before it |
| `history::Dir::open_path` | `openat(O_DIRECTORY)` | `CreateFile` with `FILE_FLAG_BACKUP_SEMANTICS` (follows, as the trusted anchor) |
| `Dir::open_dir_child` | `openat(O_DIRECTORY|O_NOFOLLOW)` | r1: `NtCreateFile` relative to the folder handle, `FILE_OPEN_REPARSE_POINT`: link/junction → 1921 (`is_eloop`), not a folder → 267 (`is_not_dir`); a cloud placeholder reopened relative to the handle and kept only if the same file id |
| `Dir::classify` | `openat(O_PATH|O_NOFOLLOW)` + fstat | r1: `NtCreateFile(FILE_OPEN_REPARSE_POINT)` relative to the handle + attribute/reparse tag (name-surrogate reparse points are `Symlink`) |
| `Dir::entries` | `read_dir(/proc/self/fd/N)` | r1: `GetFileInformationByHandleEx(FileFullDirectoryRestartInfo)` on the handle |
| `Dir::mkdir` / `unlink` | `mkdirat` / `unlinkat` | r1: `NtCreateFile(FILE_CREATE)` / delete disposition (POSIX, else classic) on a no-follow handle, both relative to the folder handle |
| `Dir::rename_child` (`rename_at`), `rename_noreplace` | `renameat`, `renameat2(NOREPLACE)` | r1: `FileRenameInformation` on a no-follow handle, `RootDirectory` = the target folder handle, `ReplaceIfExists` true / false |
| `Dir::exchange` | `renameat2(EXCHANGE)`, `Ok(false)` if refused | always `Ok(false)` |
| `Dir::create_new` | `openat(O_CREAT|O_EXCL|O_NOFOLLOW)` | r1: `NtCreateFile(FILE_CREATE, FILE_OPEN_REPARSE_POINT)` relative to the handle |
| `Dir::open_file` | `openat(O_NONBLOCK|O_NOFOLLOW)` + regular-file check | r1: no-follow open relative to the handle (as `open_dir_child`) + regular-file check |
| `Dir::sync` | `fsync` the folder | no-op (Windows cannot flush a folder opened for reading; NTFS journals renames; files are flushed before rename) |
| `history::ident` | `(dev, ino)` | `win::file_id` (volume serial, file index) |
| `history::is_absent_msg` | "(os error 2)", "No such file" | also "(os error 3)" (path not found) |
| `config_io::read_in` mode / staged permissions | copies mode bits | none: a new file takes its folder's ACL |
| `config_io` kept-copy and temp liveness | `/proc/<pid>` | `fsutil::process_alive` |
| `vault::disk_version` | `dev`, `ino` from metadata | r1: `dev` = volume serial, `ino` = file index folded to 53 bits (`fsutil::fold_53`), from the open file's handle |
| `vault::open_note_for_save` | `O_NONBLOCK` (FIFO) | plain open (Windows has no FIFO) |
| `vault::open_regular` | `O_NONBLOCK|O_NOFOLLOW` | `open_no_follow` |
| `vault::rename_path` | `to` existing is refused | same, unless `to` differs only in case and `win::same_file` says it is the same file: then renamed |
| `vault::file_id` (already split) | `(dev, ino)` | `None` (stamp only), as before this round |
| `edit::same_file` (already split) | dev/ino/ctime | size and mtime, plus (r1) `win::identity` of the read handle (volume, file index, ChangeTime) checked against the path after the read and before the write |

What that means for a user on Windows:
- **Notes save** through `write_note_based`'s existing no-exchange path (`replace_moving_aside`,
  written for NFS/SMB): stage, move the note aside, check it, publish without replacing. A crash
  in between is recovered at the next open (`recover_asides`, now with a working machine tag and
  liveness test on Windows).
- **Existing `.obsidian` files are not replaced** (`config_io` needs an exchange): the write is
  `config-no-safe-replace`, which the page already handles (the setting applies and is kept in
  Grove; one notice). New `.obsidian` files and all `.grove` files save.
- **Restore of a File recovery snapshot over an existing note**: since review r1, moved aside,
  judged and published without replacing (`restore_moving_aside`; see "Review r1 fixes").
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
- PDFs: the built-in viewer needs the WebKitGTK main-frame hook; on Windows the page shows its
  existing "viewer unavailable" fallback. A WebView2 guard needs `webview2-com`, not a direct
  dependency. WebView2 itself can show PDFs; the gap is Grove's integration.
- A folder on the way to the app config dir that is itself a junction (some managed PCs move
  `C:\Users`) makes File recovery refuse to run ("refused to follow a symlink"), as a symlinked
  ancestor does on Linux.
- A save over a note another program holds open without delete sharing (some editors, a
  virus scanner mid-scan) can fail with "Access is denied" (Windows refuses to rename over a file
  open that way). Not reproduced here.
- `keep_as_copy` and two vault callers also treat raw error 17 as "taken"; on Windows 17 is
  `ERROR_NOT_SAME_DEVICE`, which these same-folder moves do not produce.
- `clippy` was not run: no current round runs it.

## Review r1 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r1.md` (static, of 07e9249). Every item is
addressed in code or stated as a gap below. Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the same 5 lib warnings as Linux (test-only helpers), none from the test build |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the same 5 warnings |
| Linux `cargo test` | 348 passed, 0 failed, 7 ignored: the 344 of 07e9249 plus the 4 new tests (names diffed), the same 7 ignored, the same 5 warnings. Run with `TMPDIR=/tmp/grove-s1208-sf-tmp` |
| `npm test` | not rerun: no page, script or package file changed (`git diff 07e9249 -- src scripts package.json package-lock.json index.html public` is empty) |

**Blocker 1, a case-only rename erased File recovery history.** `history::relocate_locked` now
hands the move to `move_history`, which compares the opened source and destination folders'
identities (`ident`: dev/ino, Windows volume serial and file index) before merging. When they are
one folder (`a.md` and `A.md` on a volume that ignores case) only the name changes (`rename_at`,
or nothing when the names are equal); no merge, no clear, no removal. Notes and folders take the
same path. On Linux two different names are never one folder, so the merge path runs exactly as
before. Tests: `a_history_moved_onto_itself_keeps_its_snapshots_and_pending_text` (Linux, runs:
a note with two snapshots and a pending revision, and a folder, each moved onto itself, keep every
file and text; with the identity check disabled it fails, the history erased: checked once
through the gate and put back), and `a_case_only_rename_keeps_the_history_on_windows`
(Windows only: `relocate("A.md", "a.md")` and `relocate("Sub", "sub")`).

**Blocker 2, Windows lost the directory-handle confinement.** The Windows `Dir` no longer keeps
a path. Every child operation goes through the folder's own handle with ntdll calls declared in
`win.rs` (std already links ntdll; no crate):
- open, create, mkdir, classify: `NtCreateFile` with `RootDirectory` = the folder handle (the
  `openat` of NT), `FILE_OPEN_REPARSE_POINT`, case-insensitive as Win32;
- remove: a no-follow handle given a delete disposition (POSIX semantics where Windows has them,
  else the classic one);
- rename and no-replace rename: `FileRenameInformation` on a no-follow handle, with
  `RootDirectory` = the target folder's handle;
- listing: `GetFileInformationByHandleEx(FileFullDirectoryRestartInfo)` on the handle.
A folder above a held handle renamed and replaced by a junction changes nothing: no name is
resolved from a path again. Links and junctions (name-surrogate reparse points) are refused at
every step, as `O_NOFOLLOW` does. A non-surrogate reparse point (a OneDrive placeholder) is opened
again to fetch its contents, relative to the same handle, and kept only if its file id equals the
no-follow open's; otherwise 1921 (refused). `win::open_no_follow` (the vault's path-based reads)
does the same check instead of the unchecked reopen. Tests (Windows only, compiled not run):
`a_junction_in_the_history_is_refused_on_windows` (record, relocate, list refused; clear is
refused too and leaves the junction and its target: corrected in r2, see below), `a_folder_handle_ignores_a_junction_put_above_it_on_windows`
(create, mkdir, rename, list and remove through a held handle after its parent is moved and
replaced by a junction; Windows may instead refuse that move while the handle is open, and the
test accepts either), `junctions_are_refused_in_either_folder_on_windows` (`config_io`: read and
write refused for a junctioned `.obsidian` or `.grove`, the target untouched).

**3, WebView2 main-frame navigation.** wry 0.57's WebView2 backend connects `on_navigation` to
the main WebView's `NavigationStarting` only (`wry-0.57.0/src/webview2/mod.rs:741`), so on Windows
Grove now passes `NavFrame::Main`: only the app (and `about:blank`, the dev server in dev) may
load there, and a registered embed origin can no longer replace the Grove document. Frame
navigations are not seen at all on WebView2; that and the PDF viewer are in WINDOWS.md as
Windows gaps, and its embed parity claim is gone. Linux still passes `Unknown`.

**4, paths.**
- `plain_windows_path` now returns the plain form only where it is lossless: no name with a
  trailing dot or space or a device name (`windows_unsafe_component`), and under 248 UTF-16
  units (in r1 the code counted UTF-8 bytes; r2 counts UTF-16 units, as written here). Otherwise `canonical` keeps the `\\?\` path, so the vault root and every path compared
  with it is the one Windows opened. (The root the page shows is then the `\\?\` spelling; no
  separate display path was needed.)
- `rel_of` (the watcher's path to vault-relative mapping) falls back on Windows to `windows_rel`,
  which matches the root through `\\?\`/plain, `\\?\UNC\`/`\\`, `/`/`\` and case. A trailing dot
  or space is another folder. 8.3 short names are not expanded (gap).
- `recover_asides` and `sweep_temps` skip hidden folders through `skip_dir`/`is_config_dir`,
  which fold case on Windows as `ignored_component` does.
- Tests (Linux, run): `windows_event_paths_match_the_root_however_it_is_spelled`, the extended
  `plain_windows_paths_drop_only_a_drive_or_share_verbatim_prefix` (lossy forms kept) and
  `hidden_folder_names_fold_case_only_on_windows` (the sweep helpers).

**5, Windows edit identity.** `set_property` takes `win::identity` from the handle it reads
(volume serial, file index, and `ChangeTime`, the Windows `ctime`: it moves on any write or
attribute change, also one that puts the modified time back) and checks the path against it after
the read and again just before the write. `DiskVersion` on Windows now carries the volume serial
and the file index folded to 53 bits (`fsutil::fold_53`): NTFS keeps a sequence number in the
index's top 16 bits, and the page holds the version as JavaScript numbers. Test (Linux, run):
`file_indexes_fold_into_what_a_javascript_number_holds`. The path-based check-to-publish race at
the final write is the same as on Linux (unchanged).

**6, the Windows save.** `write_note_based` goes straight to `replace_moving_aside` on Windows
(`cfg!(windows)`): no exchange staging first. The limits are now spelled out in WINDOWS.md: the
path is empty between the two renames; an aside from another PC or a live process, or one that
cannot be moved back, stays as the aside or a conflicted copy; the cut-short save's new text is
lost (the editor still holds it); a sharing violation fails the save; a read-only note saves but
leaves its old copy at the aside name; no folder flush on Windows. None of this has run on
Windows; sharing violations, recovery and CRLF preservation there are unverified.

**7, existing-note restore.** Implemented: `Vault::restore_moving_aside`. Windows takes it
directly. The note is staged-for (`stage_noreplace`), moved aside (`move_aside`), and the file
that move took is judged as the exchange path judges the one it displaces: the expected version,
an approved text, or one `preserve` stored may go, and then the snapshot is published only while
the path is free (`publish_staged`); anything else is moved back (or kept as a conflicted copy if
the path was taken). A note created at the path in between stays; the restore is a conflict, and
an expected version set aside is stored first (else kept as a copy). A crash in between leaves an
aside that `recover_asides` handles, as for saves. On Linux it runs only in tests (`cfg!(test)`
on a refused exchange), so a Linux build without `RENAME_EXCHANGE` still reports the error as
before. Test (Linux, run): `a_restore_without_an_exchange_moves_the_note_aside_and_judges_it`
(plain restore, a version replaced after the check stored then restored over, put back when it
cannot be stored, an approved CRLF text, a note created at the empty path). Existing `.obsidian`
files and PDFs stay gaps, now stated plainly in WINDOWS.md.

**8, WINDOWS.md.** Opens with what was checked (the cross-target `cargo check`) and says the
first Windows build is also its first test. Node: 22.12 or newer on the 22 line (or 24 LTS), from
the locked Commander (`>=22.12.0`) and Vite (`^20.19.0 || >=22.12.0`).

**NIT, tests.** Added where Linux can run them (above). The Windows-only behavior (file
identity, case-only rename, junctions, held handles, settings) has Windows-only tests that
compile for both Windows targets and have never run. The watcher and save on Windows still have
none.

**Linux unchanged (r1).** Every r1 change on Linux is one of: `#[cfg(windows)]` code; a
`cfg!(windows)` branch that is false; `cfg!(test)`-only code (the restore fallback); a helper
that returns what the old code computed (`skip_dir`/`is_config_dir` are the old `SKIP_DIRS`
comparisons; `disk_version` reads the same metadata and cannot fail on Linux; `rel_of` tries the
same `strip_prefix` first and has no fallback on Linux); or `move_history`'s identity check, which
two different names on Linux never pass. `history.rs` imports `std::fs` only on unix at the top
(the tests import it themselves); `Kind::Other` and `NavFrame::Unknown` gain
`#[cfg_attr(windows, allow(dead_code))]`.

**Gaps after r1.**
- Still not built, linked, bundled or run on Windows; the new ntdll code is type-checked only.
  `NtCreateFile` relative opens, `FileRenameInformation` with a `RootDirectory`, the POSIX delete
  and the handle listing are standard NT calls (std's own `remove_dir_all` opens relative to a folder handle with
  `NtCreateFile` and deletes by disposition too), but their
  access rights and error mapping here have not met a real NTFS volume, OneDrive placeholder or
  SMB share.
- `Dir::sync` is still a no-op on Windows (no folder flush).
- 8.3 short names in watcher events are not expanded.
- ReFS file ids are 128 bits; `win::file_id` uses the 64-bit index, which may not be unique there.
- Frame navigations inside embeds are not guarded on WebView2 (wry has no `FrameNavigationStarting`
  hook); PDFs show the fallback; existing `.obsidian` files are not replaced.

## Review r2 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r2.md` (static, of c415137). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the same 5 lib warnings; none from the test build (a first run caught 4 test-only errors, `unwrap_err` on types without `Debug`, and 4 Windows-only warnings; fixed) |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the same 5 lib warnings (run after a machine reboot, with the scratch shim recreated as before) |
| Linux `cargo test` | 352 passed, 0 failed, 7 ignored: r1's 348 plus the 4 new tests (names diffed), the same 7 ignored, the same 5 warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

**Blocker, a write through a handle kept open across the move aside could be lost.** A save, a
restore and (new in r2) a Windows property edit now hold the aside from the moment it is judged
until it is released: `fsutil::hold_aside` → `win::hold`, which opens the aside without following
a link, with `DELETE` access and sharing reading only. While that handle is open no other program
can open the file for writing, move it or delete it; a program that already has it open for
writing (or deleting) makes the open fail with a sharing violation. The aside's bytes (and, for a
restore, its identity) are read through that handle, history is stored while it is held, and the
aside is removed through it (`win::dispose` on the held handle), so the bytes judged are the bytes
removed. When the hold fails, nothing is judged or removed: the staged bytes are dropped and the
note is moved back (`back_from_aside`), with an error saying the note is open in another program,
or naming the aside if it cannot go back. Linux: `HeldAside` is the path; `read` is `fs::read`,
`remove` is `fs::remove_file`, as before, and `hold_aside` cannot fail. A cloud placeholder aside
is held through the no-follow handle and read through a second, following open made while the
name is pinned by the first and checked to be the same file.
Tests: `a_writer_holding_the_note_keeps_what_it_writes_later_on_windows` (a writer opened with
std's read/write/delete sharing before the save and before the restore; both put the note back
and fail; the writer's later bytes are in the note; no aside or temp), and
`a_held_aside_cannot_be_written_moved_or_deleted_on_windows` (from the new `aside-held` test
step: open for writing, rename and delete all fail; the save completes). Both Windows only,
compiled, not run. A writer that gets in after the aside read is exactly what the hold makes
impossible, so no test can order one there. WINDOWS.md no longer promises unconditional
preservation: it says what the hold covers and that a program writing other than through the file
system is out of Grove's sight.

**2, long descendants of a short root.** `ensure_inside` on Windows compares
`probe.canonicalize()` (always the `\\?\` form on Windows) with the root turned into that form
(`verbatim_windows_path`, the inverse of `plain_windows_path`, so lossless). A short root kept
plain and a long descendant kept verbatim are compared in one form. Linux still compares
`canonical(probe).starts_with(root)`. Tests: `verbatim_windows_paths_are_the_inverse_of_plain_ones`
(Linux, runs: drive, UNC, round trip, other forms kept, a 260-letter descendant under a short root)
and `notes_under_a_long_folder_are_inside_a_short_vault_on_windows` (Windows only: read an existing
note and create a new one under a 300-character folder).

**3, property edit publication.** On Windows `set_property` publishes through
`fsutil::replace_if_unchanged`: stage, move the note aside, hold it, compare its bytes with the
bytes the edit was made from, publish only while the path is free, remove the held aside. A
different version is moved back (or kept as a conflicted copy if a file was created at the path)
and the edit loop reads again (`continue`, the same three tries, then `Conflict`); a file created
at the empty path stays and the loop reads it. Linux keeps `atomic_write_durable` (rename over the
note), unchanged. Test: `a_replace_if_unchanged_keeps_every_other_version` (Linux, runs the Windows
function: replaced; changed before the move aside, moved back; gone; publication failure put back;
a failed move back named in the error with the aside keeping the bytes; a failed aside read put
back).

**4, rollback after a failure past the first move.** Save (Windows): an aside read failure now
moves the note back no-replace, and a failed publication reports a failed move back with the
aside's name (`back_from_aside`); Linux keeps both branches as they were (`cfg!(windows)`).
Restore (Windows directly, Linux in tests only): every failure after the move aside moves the note
back, and a failed move back is in the error with the aside's name. WINDOWS.md separates a failed
first move (nothing changed) from a failure after the path was emptied (moved back, or the aside
named). Tests: the publication-failure and failed-rollback cases in
`a_restore_without_an_exchange_moves_the_note_aside_and_judges_it` and
`a_replace_if_unchanged_keeps_every_other_version`, through the test-only `fail_step` points
`publish-staged`, `aside-back` and `aside-read`.

**5, the no-follow retry.** Both retries (the path-based `win::open_no_follow` and the
handle-relative `open_child`) now pin the name before the following open: a second no-follow open
of the same name that shares reading and writing but not deleting, checked to have the first
open's file id, and held across the following open. While it is held no one can rename or delete
the file at that name, so no link can be put in its place and the following open reaches that file
(a cloud placeholder's own reparse point is handled by its filter, which names no other place); the
file-id check after it stays. A pin that cannot be had (another program holds the file with delete
access) fails the open rather than retrying without it. `open_no_follow` now tests the
name-surrogate tag explicitly (`attribute_tag`) instead of `is_symlink()`. The folders above the
last name of a path-based open are followed, as on Linux.

**6, the listing parser.** The `FILE_FULL_DIR_INFO` walk moved to `fsutil::full_dir_names`, plain
bytes: each record is checked for a whole 68-byte header, an even name length, a name that ends
inside the buffer, and a next offset that is at least a header long and lands inside the buffer;
anything else is `InvalidData`. Test: `directory_records_are_read_only_within_the_buffer` (Linux,
runs: two records, an empty name, a short header, an odd and an overlong name length, next offsets
inside the header, past the end and at `u32::MAX`, an empty buffer).

**7, tests that Windows can run.** The restore test now puts the other writer's version in place
through a `before-aside` test step that save, restore and `replace_if_unchanged` all fire just
before their move aside, so on Windows (which never reaches the exchange's before-rename hook) the
unseen, put-back and approved-text cases exercise the same path (compiled there, not run); publication failure and a failed move back were
added. New: `a_same_length_version_with_the_old_modified_time_is_not_overwritten` (edit, Linux
runs it: after the read another version of the same length is put in place, by rename and by
writing into the file, and the modified time set back; the edit sees it through the identity check
(Linux: inode and ctime; Windows: file index and ChangeTime) and is made on that version).

**NITs.** The canonicalization cutoff now counts UTF-16 units, as the notes said (test: 200
two-byte letters stay plain). The junction test now asserts that clear is refused and that the
sentinel's bytes and the junction are unchanged; the r1 note saying clear removes the junction is
corrected above.

**Linux unchanged (r2).** On Linux: `hold_aside`/`HeldAside` do the same `fs::read` and
`fs::remove_file` on the same path at the same points, and cannot fail; the new rollback and
messages in the save are behind `cfg!(windows)`; the property edit's new publication is
`#[cfg(windows)]`; `ensure_inside`'s new comparison is `#[cfg(windows)]`; `win.rs` is Windows only;
`plain_windows_path`, `verbatim_windows_path` and `full_dir_names` are pure functions Linux only
tests; `fail_step`, `injected` and the new `fire_step` points are `#[cfg(test)]`; the restore path
runs on Linux only in tests, as in r1.

**Gaps after r2.** Those after r1, and:
- The hold, the pin and the property-edit publication are type-checked only; their sharing
  behavior is as documented for NTFS and has not met a real volume, OneDrive placeholder (a
  placeholder that must still be downloaded while pinned may fail to read) or SMB share.
- A property edit on Windows now takes the move-aside path, so it has the same empty-path moment
  as a save.
- A program that holds the note with delete access when Grove pins a cloud placeholder makes that
  read fail instead of retrying.

## Review r3 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r3.md` (static, of d9a2dc3). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the same 5 lib warnings (a first run showed a sixth, `verbatim_windows_path` used only by tests now; made `#[cfg(test)]`, rerun clean) |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the same 5 lib warnings |
| Linux `cargo test` | 354 passed, 0 failed, 7 ignored: r2's 352 plus `recovery_keeps_an_aside_it_cannot_hold` and `a_save_that_cannot_hold_its_aside_puts_the_note_back_and_says_why`; the same 5 warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

**Blocker, startup recovery could remove an aside a surviving writer still wrote to.**
`recover_asides` now holds the aside it claimed (`hold_aside`, as save and restore do) before it
reads it, and keeps the hold through every comparison that can lead to its removal: the bytes are
read through the hold, and a sealed placeholder or an aside whose bytes the note holds too is
removed through it (`removed`), so the bytes judged are the bytes removed. An aside that cannot be
held (Windows: a program still has it open for writing or deleting) is `Left` under its claimed
name; that name carries this process's id, so a later Grove judges it again. To put an aside back
the hold is let go for the move (`HeldAside::move_noreplace`; Windows refuses moves of a held file,
Grove's own too), and taken again, with the bytes read again, when the path turned out taken; to
keep it as a conflicted copy the hold is let go first (a move keeps whatever it holds). Linux: the
hold is the path and cannot fail, the read is `fs::read`, the removal `fs::remove_file`, the move
`move_noreplace`, in the same order; the bytes are not read again. Tests:
`recovery_keeps_an_aside_it_cannot_hold` (Linux runs it, through a test-only `aside-hold` failure:
the note holds the aside's bytes, and the aside is still kept, under its claimed name) and
`recovery_keeps_an_aside_a_writer_still_has_open_on_windows` (Windows only, compiled, not run: a
writer opened with std's read, write and delete sharing on the aside, the note recreated with the
same bytes; recovery leaves the aside, and the writer's later bytes are in it). WINDOWS.md now
describes recovery by what it keeps.

**2, the no-follow retry.** A pin now shares reading only (`FILE_SHARE_PINNED`), so while it is
held no other program can open the file to write to it, move it or delete it, and the pin cannot
be had while one has it open for writing or deleting (that open then fails; nothing is retried
without the pin). The reparse point is read from the pin itself and must be the one the first
open saw, with the same file id (`pinned`), before the following open; after it, the followed
handle must be the pinned file and the pin must still have that reparse point (`followed`). The
path form (`open_no_follow`) now opens the folder the path is in once and opens the name relative
to that handle (`open_child`), as the handle form does, so the folders above are resolved once;
`hold` does the same. What sharing cannot exclude: a program that already had the file open with
attribute-writing access only (sharing does not bind such an open) could change the reparse point
between the pin's check and the following open; the check after it then refuses the result, but
the following open has been made. The Windows documentation says setting a reparse point takes
write access to the file; whether attribute access alone suffices was not tried.

**3, a vault root that is no valid Unicode.** Containment builds the root's `\\?\` form from its
own UTF-16 units (`verbatim_windows_wide`, which `verbatim_windows_path` now wraps), so a root
with an unpaired surrogate (kept verbatim by `canonical`) compares as itself instead of failing
`to_str`. Test: in `verbatim_windows_paths_are_the_inverse_of_plain_ones` (Linux runs it: a drive
and a UNC path with an unpaired surrogate keep every unit and stay the prefix of a descendant).

**4, the listing parser.** A next record must start on an 8-byte boundary, at or past the end of
this record's name, and inside the buffer; an empty name is malformed. `list_at` zeroes its
buffer before each call, so a record pointing past what the call wrote reads zeros, which is an
empty name and so an error, never a stale record from the previous batch. Test:
`directory_records_are_read_only_within_the_buffer` (Linux runs it: a next record inside this
one's name, a misaligned one, an empty name, and the r2 cases).

**5, hold failures reported as they are.** `fsutil::hold_refused` names a program that has the
note open only for a Windows sharing violation (error 32), and otherwise says the note could not
be held, with the error. Saves and restores use it (`in_use`), and a property edit's
`replace_if_unchanged` now moves the note back and returns that error instead of reading again.
WINDOWS.md: later writes land in the note only once it is back (otherwise in the aside the
message names); recovery of a read-only note's aside is described as it is. A removal that fails
during recovery on Windows (a read-only aside) is now `Left` and the scan goes on; on Linux it
still ends the scan with the error, as before. Tests: the `aside-hold` cases in
`a_replace_if_unchanged_keeps_every_other_version`,
`a_restore_without_an_exchange_moves_the_note_aside_and_judges_it` and
`a_save_that_cannot_hold_its_aside_puts_the_note_back_and_says_why` (Linux runs all three).

**NIT, raw error 17.** Every `raw_os_error() == Some(17)` (`EEXIST` on Linux, a cross-device move on
Windows) is now `cfg!(unix) && …`, in fsutil, vault and one fsutil test; `AlreadyExists` covers
Windows.

**Linux unchanged (r3).** Recovery on Linux makes the same calls in the same order (the hold is
the path; nothing is read again); the `aside-hold` failure and `fail_step` are `#[cfg(test)]`;
`hold_refused` gives the message the generic branch gives (Linux holds never fail outside tests);
the raw-17 checks are unchanged on Unix; the removal-error change is `cfg!(windows)`; `win.rs` is
Windows only; `verbatim_windows_wide` and the parser are pure functions Linux only tests.

**Gaps after r3.** Those after r2, and:
- A pin now fails while another program has the file open for writing, so a cloud placeholder
  that a sync client is writing cannot be opened until it lets go.
- An attribute-only handle opened before the pin is not excluded (see 2).
- None of the r3 Windows behavior has run on Windows.

## Review r4 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r4.md` (static, of f20c798). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the same 5 lib warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the same 5 lib warnings |
| Linux `cargo test` | 354 passed, 0 failed, 7 ignored; the same test names as r3 (the new Linux cases are in existing tests; the four new tests are Windows only); the same 5 warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

**Blocker 1, recovery could remove an aside on the word of a note that then went.** On Windows
recovery now holds the note at the aside's path too (`hold_aside(&original)`: opened relative to
its folder without following a link, a regular file, sharing reading only) from before it reads
it until the aside has been removed, and removes the aside only while both are held and hold the
same bytes. While the note is held no other program can write to it, move it or delete it, so the
bytes that justified the removal are still at the note's path afterwards. A note that cannot be
held (a link or junction, a folder, a cloud file not wholly on this PC, or one open for writing
elsewhere) is not trusted: the aside is kept as a conflicted copy beside it. Linux reads the note
by its path, as before. Test: `recovery_holds_the_note_it_compares_with_on_windows` (Windows only,
compiled, not run: from a new `original-read` test step right after the comparison, deleting and
rewriting the note both fail, the aside is removed, and the note keeps its bytes). No test makes
a file symbolic link (that needs a privilege on Windows); a link is refused by the same hold that
refuses junctions in the r1 tests. WINDOWS.md lists what recovery removes, puts back and keeps.

**Blocker 2, a lost publication race removed the old note.** When `replace_if_unchanged` finds a
file created at the note's path while it was empty (`AlreadyExists` from the no-replace publish),
that file stays and the version Grove set aside (held, and equal to what the edit read) is now
kept beside it as a conflicted copy, never removed: it was never compared with the newcomer. The
caller reads the newcomer again, as before. If the copy cannot be made the error names the aside.
Test: in `a_replace_if_unchanged_keeps_every_other_version` (Linux runs it, through a new
`before-publish` test step that puts other bytes at the path: the newcomer stays, the conflicted
copy holds the old bytes, no aside is left).

**Blocker 3, a folder swapped for a junction after the check.** New `fsutil::anchor(root, dir,
create)` → `win::hold_folders`: the vault root is opened by its path (the trusted anchor, as
history's handles start from), and every folder below it down to `dir` relative to the one above,
without following a link or junction (one is refused, as is a cloud folder not wholly on this
PC), each held with `FILE_SHARE_FOLDER` (reading and writing shared, deleting not), so no folder
on the way can be moved, deleted or replaced while the change runs. With `create`, a missing folder
is made relative to the one above (`create_folder_at`) and then opened the same way. Every vault
change holds one for as long as it runs: `write_note_expected` (saves and restores),
`write_note_based`, `put_file_bytes`, `create_note`, `create_folder` (whose folders it makes),
`rename_path` (both folders, the new one made), `delete_path` (and the trash folder, made), and
`set_property`. A swap before the hold is refused by it; a swap after it cannot happen. The paths
the change then uses run through exactly these folders, because none of their names can change
while held. Linux: `anchor` does nothing, or `create_dir_all` where the caller did, with the same
error text; the write paths pass `create` only on Windows (`cfg!(windows)`), as their own writes
make missing folders later on Linux. Test: `a_folder_swapped_for_a_junction_is_refused_on_windows`
(Windows only, compiled, not run: from the new `before-anchor` step, a swap to a junction to a
folder outside makes the save fail with nothing outside touched; from `before-aside`, once the
folders are held, the swap's rename fails and the save lands in the vault).

**4, the no-follow retry.** Grove no longer follows a reparse point anywhere it opens without
following (`open_child`, so `open_no_follow`, `open_file_at`, `open_folder_at`; `hold`;
`hold_folders`). A symbolic link or junction is refused as before; a cloud file or folder whose
contents are all on this PC (the Cloud Files tag, no offline or recall attribute) is used through
its no-follow handle, which reads its local contents with nothing followed; any other reparse
point (a placeholder not wholly downloaded, a deduplicated file, an unknown tag) is refused
(`Unsupported`). The pin and the second, following open are gone (`pinned`, `followed`,
`FILE_SHARE_PINNED`, and `Held`'s separate reader). This corrects the r2 and r3 notes, which
described reading a placeholder through a following open made while the name was pinned.

**5, both errors kept.** `replace_if_unchanged` now returns the error that stopped it (the hold,
the aside read or the publication) followed by what the move back did (`back_after`): "put back
as it was", or "could not be put back: …" with the aside's name. WINDOWS.md makes a successful
rollback conditional for property edits too. Test: the hold-and-move-back case in
`a_replace_if_unchanged_keeps_every_other_version`.

**6, a read error no longer ends the scan.** On Windows a failed read of a held aside (the first
read and the one after the hold is taken again) keeps the claimed file (`Left`) and the scan goes
on; Linux still ends the scan with the error, as before. WINDOWS.md says recovery removes Grove's
own sealed placeholders whether or not a note is at the path.

**7, moves and create-only writes that replaced.** Windows: `rename_path` moves with
`move_noreplace` (a name that arrives after the check fails the rename: "already exists"), except
a change of case only, which still uses `fs::rename` onto the same file; `delete_path` moves to the
trash with `move_noreplace`; `put_file_bytes` without `replace` publishes with
`publish_noreplace` ("already exists"). Linux keeps `fs::rename` and `atomic_write`. Test:
`moves_never_replace_a_file_that_arrives_after_the_check_on_windows` (Windows only, compiled, not
run: a file put at the new name and at the trash name from the second `before-anchor` step, after
the free-name check, stays and the move fails; a change of case renames). Also: `keep_as_copy`'s
"no free name" error is raw 17 on Unix only, `AlreadyExists` elsewhere.

**NITs.** The overlap fixture now has a valid last record at offset 72, inside the first record's
name, which a parser checking only the header length would accept; only the new overlap check
rejects it. The Windows writer recovery test asserts that the aside kept is the claimed one, not
the original (so the hold refused it, not the claim).

**Linux unchanged (r4).** `anchor` on Linux holds nothing; where it replaced a caller's
`create_dir_all(parent)` it calls exactly that with the same error text, and the write paths pass
`create = cfg!(windows)`. The Windows-only branches are `cfg!(windows)` or `#[cfg(windows)]`
(recovery's note hold and read errors, the no-replace moves and publication); `win.rs` is Windows
only; `replace_if_unchanged` runs on Linux in tests only; the new test steps are `#[cfg(test)]`.

**Gaps after r4.** Those after r3, except the two about the pin (there is no pin and no following
open now), and:
- A vault change on Windows fails while another program holds one of the folders it is in open
  with delete access.
- A cloud file or folder that is not wholly on this PC can no longer be restored over, recovered
  next to, held, or used by history until it is downloaded (the editor's open downloads notes).
- The vault root's own path is trusted, on Windows as on Linux: a folder above the vault swapped
  while a change runs is not guarded against.
- None of the r4 Windows behavior has run on Windows.

## Review r5 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r5.md` (static, of 8106855). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the same 5 lib warnings (two test-build warnings from the new cfg gates, an unused `OpenOptions` import and the now Unix-only `PublishHooks`, were fixed before this run) |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the same 5 lib warnings |
| Linux `cargo test` | 355 passed, 0 failed, 7 ignored; the r4 names plus `fsutil::tests::a_replace_keeping_never_loses_a_version_it_did_not_read` (the seven new vault tests are Windows only); the same 5 warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

**The mechanism (blockers 1 and 2).** `win::hold_folders` now returns a `FolderHold` and
registers each folder it holds, under the path it was reached by, in a per-thread list that
the hold's drop clears. Every file call the vault's write layer makes on Windows asks that list
for the folder the path is in, and when that folder is held it makes the call relative to the
held handle, never by the folder's path. The calls are: `win::create_new` (the temp file, the
placeholder), `win::rename` (publish, move aside, move back, claim, conflicted copy, rename,
trash), `win::remove_file`, `win::create_dir`, `win::remove_tree`, `win::children`, `win::hold`
and `win::open_no_follow`. Inside those calls every child is opened with
`FILE_OPEN_REPARSE_POINT`: a junction is moved or removed itself, never followed. `fsutil`
reaches them through small wrappers (`create_new`, `remove_path`, `rename_replacing`,
`create_dir_new`, `remove_tree`), which on Linux are exactly the `std::fs` calls used before. A
path whose folder no change holds is used as a path, as before r5. That covers other work during
a change, such as File recovery's own files (which hold their own folders) and reindexing a moved
folder. A move between a held folder and one that is not held is refused.

**Blocker 1, recovery and the temp sweep went by path.** On Windows, `recover_asides` and
`sweep_temps` now walk the vault through held folders (`recover_held`, `sweep_held`). Each folder
from the vault root down is held before it is listed, it is listed through its handle, and a
folder below is held, never through a junction, before it is walked. Every claim, hold,
comparison read, move back, conflicted copy and removal of an aside, and every temp removal, is
then made relative to the folder that was listed. A folder that cannot be held (swapped for a
junction after it was listed, a cloud folder not wholly on this PC, held by another program with
delete access) is skipped and left for a later open. The per-aside judgment is one function
(`recover_one`) for both systems; the Linux walk is the old `read_dir` loop calling it
(`sweep_by_path` is the old sweep loop unchanged). Test (Windows only, compiled, not run):
`a_folder_swapped_after_it_was_listed_is_not_walked_on_windows`. From a new `listed` test step
fired after the root is listed, it moves a subfolder away and puts a junction to an outside
folder at its name. The sweep removes nothing outside and recovery claims nothing outside.

**Blocker 2, mutations re-resolved the parent chain by path.** With the registry above, staging,
publishing, moving aside, moving back, conflicted copies, removals, renames, the trash and a
permanent delete all happen relative to the held folder handles. An empty held folder turned into
a junction where it stands therefore no longer redirects anything. A permanent delete on Windows
now removes folder by folder through handles (`win::remove_tree`), and a link inside is removed
itself. `create_folder_at` now passes `FILE_OPEN_REPARSE_POINT` on its create. Test (Windows only,
compiled, not run): `an_empty_held_folder_turned_into_a_junction_does_not_redirect_on_windows`.
From a new `anchored` test step fired once the folders are held, it turns the destination folder
into a junction to an outside folder in place (`FSCTL_SET_REPARSE_POINT`, test-only helper
`win::make_junction_in_place`), then renames into it and creates a note in it. Nothing appears
outside. WINDOWS.md's "Folders are held" section now says what the code does. It names the two
things still by path: an ordinary save's first read of a note, and the vault folder's own path
(trusted, as on Linux).

**Blocker 3, the save with no base replaced unseen.** On Windows `replace_note` (the bridge's
`write_note` with no base and no expected version, used by Bases cells and views) now goes
through `fsutil::replace_keeping`. The note is moved aside and held, and the new text goes in
only while the path is free. The version it displaced is removed, through its hold, only when it
is exactly the bytes read before the write. Any other version, including one written between that
read and the move aside, is kept beside the note as a conflicted copy. A file that takes the
empty path in that moment stays: nothing is written, the version set aside is kept as a copy, and
the bridge gets "note-changed-on-disk" as for any conflict. A note that cannot be held is moved
back and the save fails, as for editor saves. **Linux has the same gap, and it predates SF:**
`replace_note` renames over the note there, so a version another program writes between Grove's
read and its rename is replaced unseen. That is unchanged by this review, as the brief asked.
WINDOWS.md says so, and says the one unconditional replacement left on both systems is an
attachment Grove was asked to replace. Tests: `a_replace_keeping_never_loses_a_version_it_did_not_read`
(runs on Linux against the function: what was read is replaced cleanly; a version written after
the read is kept; a file read as missing but present is kept; a collision keeps both; a hold
failure puts the note back; a missing note is just written) and
`a_save_with_no_base_keeps_a_version_written_after_its_read_on_windows` (Windows only, compiled,
not run: through `Vault::write_note`).

**4, a based save's publish collision removed its aside.** On Windows the editor save now keeps
the version it set aside as a conflicted copy when a file takes the empty path before the publish,
instead of `held.remove()`. That version matched the editor's base only once normalized, and was
never compared with the newcomer. The editor gets the newcomer, as before. If the copy cannot be
made, the error names the aside. Linux keeps `held.remove()`, as before. Test (Windows only,
compiled, not run):
`a_based_save_keeps_its_set_aside_version_when_a_file_takes_the_path_on_windows`, using a new
`before-publish` test step in `replace_moving_aside`, which fires nothing outside tests.

**5, a case-only rename replaced.** On Windows every rename, including a change of case only,
now goes through `fsutil::move_noreplace` (handle-relative, no replace). The case-only check now
only lets the rename past the "already exists" precheck. Windows lets an entry take its own name
in another case without replacing. A distinct file at that name (a case-sensitive folder) makes
the rename fail, and both stay. Test (Windows only, compiled, not run; skipped where `fsutil.exe
file setCaseSensitiveInfo` cannot make a folder case-sensitive):
`a_case_only_rename_never_replaces_a_distinct_file_on_windows`. `A.md` and its hard link `a.md`
pass the check, then `a.md` becomes a file of its own before the move. The rename fails and both
files keep their bytes.

**6, Win32 error 50 entered the Unix fallbacks.** `flag_refused` is now `false` on Windows. A
no-replace move the file system refuses fails as it is, never falling back to a hard link and
unlink, or to a check followed by a replacing rename. `exchange_refused` keeps answering
`ERROR_NOT_SUPPORTED` on Windows, as `rename_with`'s own refusal of an exchange, so the exchange
callers still take their move-aside path. The eight tests that drive the Unix fallbacks
(`refuse_noreplace`, `refuse_hard_link`, `fail_claim_lookup`) are now `#[cfg(unix)]`. New test
(Windows only, compiled, not run): `a_refused_no_replace_move_has_no_fallback_on_windows`.

**7, partly hydrated cloud folders.** Unchanged in code: a folder that is a cloud placeholder not
wholly on this PC is still refused, never followed. WINDOWS.md's cloud section now says that
saving, renaming or deleting in such a folder can fail until it is kept on this device.

**8, a new folder made by another program counted as Grove's.** On Windows `create_folder` holds
(and makes) the folders above the new one, then makes the new folder itself only while its name
is free (`fsutil::create_dir_new`: `FILE_CREATE` relative to the held parent). One that another
program made first is "already exists". Linux keeps `create_dir_all`. Test (Windows only,
compiled, not run): `a_new_folder_another_program_made_first_already_exists_on_windows`.

**Nit, conflicted copies.** WINDOWS.md now says that they keep the note's extension, so they show
in the file list and search like notes. Grove never removes them, so they can gather next to a
busy note. Up to 50 share one minute's name; after that the version stays at its hidden aside
name for the next open.

### Linux unchanged

Every Windows change is behind `#[cfg(windows)]` or `cfg!(windows)`. The new `fsutil` wrappers
call exactly the `std::fs` function each call site used before (`OpenOptions::create_new`,
`fs::remove_file`, `fs::rename`), and the Linux `recover_asides` and `sweep_temps` are the
previous loops with the per-aside body moved into `recover_one` (each `continue` became a
`return Ok(())`, with nothing after it in the loop). `replace_keeping`, `create_dir_new` and
`remove_tree` are not called on Linux outside tests. `anchor`'s new `anchored` step and the
walks' `listed` step exist only in test builds. The eight Unix-fallback tests still run on Linux.
Linux `cargo test` runs the same tests as r4 plus one new one, all passing.

### Gaps

- None of the Windows tests have run on Windows (no Windows machine or VM here); they compile
  for both Windows targets.
- An ordinary save's first read of the note, and the vault folder itself, still go by path, as
  WINDOWS.md says.
- The held-folder list is per thread. Every vault change runs its file calls on the thread that
  holds its folders, so a call from another thread would go by path, as before r5.
- Linux keeps the unbased-save gap (blocker 3), as the brief asked.

## Review r6 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r6.md` (static, of 0a26fb3). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 355 passed, 0 failed, 7 ignored; the same 362 test names as r5; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

**Blocker 1, the staged file was published and cleaned up by name.** On Windows every staged
file is now made by `win::create_held`. It is created exclusively relative to its held folder,
never through a link, with read, write and `DELETE` access, and shares reading only. While Grove
has it open, no other program can write to it, rename it or delete it. `Staged` carries that
handle, not a name. The no-replace proof, the publication and the cleanup all go through it:
`win::rename_open` renames the open file with `FileRenameInformation` relative to the target's
held folder, and `win::dispose` deletes it. So what is published is exactly the file Grove wrote,
and a cleanup removes only that file. The receipt's metadata is read through the same handle, so
it is the published file's. The same holds for `publish_noreplace` (new notes and files) and for
the replacing write behind `atomic_write` (attachments Grove was asked to replace, settings).
Windows has no exchange, and `publish_exchange*` now refuse before anything is staged. These cover
saves, restores, property edits, new notes and files alike. The old file's attributes, copied to
the new one, are read from the entry itself relative to its held folder, and `create_dir_all` runs
only when no change holds the folder. Test (Windows only, compiled, not run):
`a_staged_file_cannot_be_changed_before_it_is_published_or_removed_on_windows`. From the
`before-aside` step it tries to write, rename and delete the staged temp, and all three fail; the
note gets Grove's bytes. Then the same tries from `before-publish`, with the publication failing:
the temp is removed, nothing else is, and the note is as it was.

**Blocker 2, the move aside could replace or remove another file at the aside name.** On
Windows, `fsutil::take_aside` now replaces `move_aside` followed by `hold_aside`. It holds the note
first (`win::hold`: no-follow, `DELETE`, sharing reading only), then renames it through that hold,
never replacing, to an aside name nothing has, trying the next name if one is taken. No
placeholder is made any more, so no file at an aside name is ever replaced or removed by Grove.
Every later step goes through the same hold: the read, putting it back
(`HeldAside::move_noreplace`, which now renames through the hold and keeps holding on failure),
the conflicted copy (new `HeldAside::keep`), and the removal. All callers use it: the based save,
the restore, property edits and the save with no base. Recovery on Windows holds the aside before
it claims it and claims it through the hold (`HeldAside::claim`), so the claimed file is the one
judged, moved back or kept. A note that cannot be held is now left where it is, rather than moved
and put back, and the error says "left as it was". On Linux `take_aside` is `move_aside` then
`hold_aside`, exactly as before, and a hold that fails there is put back as before. The tests that
inject a hold failure expect "left as it was" on Windows and "put back as it was" on Linux.
`recovery_keeps_an_aside_it_cannot_hold` and the Windows writer test expect the aside left at its
own name on Windows. WINDOWS.md says the hold comes first.

**Blocker 3, a permanent delete could empty a moved folder and remove another at its name.**
`win::remove_tree` now opens each folder once, relative to the folder above, without following,
with `DELETE`, list and traverse access, sharing reading and writing but not deletion. No other
program can move or delete it while Grove has it. Grove lists it through that handle, removes
each child through the handle that child was opened with (folders the same way, recursively), and
then removes the folder through the same handle. It is never opened by its name again. A link or
junction is removed itself. A file is opened for deletion only. Test (Windows only, compiled, not
run): `a_folder_deleted_for_good_cannot_be_moved_while_it_is_emptied_on_windows`. It uses a new
test step, `pinned`, fired once the chosen folder is held: moving the folder fails, and the delete
then removes it.

**Should-fix 1, path reads and creations inside held changes.**
- The staging paths no longer call `create_dir_all` for a held folder.
- They read the old attributes through the held folder, never following (blocker 1).
- Windows `open_note_for_save` (an ordinary save's read, and the collision read that returns the
  editor's merge text) now opens relative to the held folder, never through a link. A link note
  could not be held for the save anyway.
- Property edits on Windows read the note's stats and text the same way (`win::metadata_no_follow`,
  `win::open_no_follow`). `win::path_has` opens relative to the held folder without following.
- The vault's exists and is-folder checks (save, editor save, new folder, rename, delete) go
  through `fsutil::exists_here` / `is_dir_here`: on Windows the entry itself, relative to its held
  folder; on Linux `Path::exists` / `is_dir`, as before.
- The new folder's index refresh now runs while its folders are held.
- The index refresh on Windows drops a path when a folder on the way is a link or junction
  (`fsutil::through_link`). It still reads by path and can be raced, as WINDOWS.md says.
- Recovery's existence probe reads the note's entry relative to the held folder.

WINDOWS.md's "Folders are held" now names the trusted vault folder, the remaining path reads, and
what the hold cannot stop.

**Should-fix 2, the registry's spelling and the walks' continuity.**
- The registry now compares a normalized spelling: `/` as `\`, the `\\?\` and `\\?\UNC\` prefixes
  dropped, no trailing separator, upper case.
- A change (create, held create, rename, rename through a handle, remove, new folder, delete) in a
  folder that lies inside a held vault root but is not itself held is refused. It no longer falls
  back to the path. Reads still fall back, because the index reads a moved folder's notes after a
  rename.
- The open-time walks no longer reopen the root for each folder. The vault folder is held once,
  and each folder below is opened from the handle that listed it (`FolderHold::descend`) and
  listed through its own handle (`FolderHold::children`).
- Explicit handles are not threaded through every vault call. The normalized registry plus the
  refusal is the guarantee, and WINDOWS.md says a folder spelled by another name (8.3, another
  mapping) is refused.
- Test (Windows only, compiled, not run):
  `held_folders_are_known_by_other_spellings_and_unheld_ones_refuse_changes_on_windows`. It covers
  mixed case, verbatim and trailing-separator spellings, refused changes in an unheld folder and in
  an unheld subfolder of a held one, and a change in the held folder. Where `\\localhost\C$`
  reaches the test folder, it also checks the UNC share's plain and verbatim spellings.

**Should-fix 3, a byte-only change was discarded by a based save.** On Windows, when the based
save's publication succeeds and the bytes it set aside differ from the bytes it read before the
save (only line endings or the byte order mark changed, so they matched the base once
normalized), the set-aside version is kept as a conflicted copy and the editor gets
`BasedWrite::Kept`. If no copy can be made, the save still counts as done and the version stays at
its aside name for the next open. Test (Windows only, compiled, not run):
`a_based_save_keeps_a_version_that_differs_only_in_line_endings_on_windows`. A restore keeps its
editor-text semantics, and WINDOWS.md now says that File recovery stores editor text (plain line
endings, no byte order mark), not exact bytes.

**Should-fix 4, a committed save could be reported as failed, and its copy was invisible.**
`replace_keeping` now reports where it kept a version as `Kept::Copy(path)` or `Kept::Aside(path)`.
Once the new bytes are in, it never returns an error: a copy that cannot be made leaves the
version at its aside name (`Kept::Aside`), which the next open's recovery keeps. The vault indexes
a copy (`note_copy`) and hands its name to the bridge once (`Vault::take_kept_copy`, Windows only;
on Linux it is always `None`). The bridge's save with no base then replies with success and
announces the copy to every window (`WriteOutcome::SavedCopy`). A copy made when a file took the
path (a conflict) is indexed too. The r5 test now checks the name reaches the caller once.
WINDOWS.md says no automatic cleanup removes conflicted copies, and that users move or delete them
as notes.

**Should-fix 5, temp ownership on shared vaults.** Windows temps are now named
`.{name}.{machine}.{pid}.{nanos}.grove-tmp`, and the open-time sweep removes only those carrying
this machine's tag from a dead process (`temp_machine_owner`). Another machine's temp, and an
older temp without a machine, are left alone. `.obsidian`'s own temps (`config_io`) are
unchanged. Aside names are now built directly, with the same result on Linux as before. Test
(Windows only, compiled, not run): `the_sweep_leaves_temps_it_cannot_tell_are_its_own_on_windows`.
The two sweep tests that write a dead temp now name it with `fsutil::dead_temp`, which gives
exactly the old name on Linux.

**Nit.** `an_empty_held_folder_turned_into_a_junction_does_not_redirect_on_windows` now counts
that both conversions happened, and checks the vault afterwards. The rename either refused with
the note still at its name, or moved the note away from its old name; either way nothing landed
outside the vault. A refused create leaves no temp. The `Anchor`, `anchor` and `FolderHold` docs now say what the hold does not
cover: an empty held folder can still become a junction where it stands, path reads still go by
path, and the registry matches folders by path spelling, not identity.

### Linux unchanged

Every Windows change is behind `#[cfg(windows)]` or `cfg!(windows)`. Shared code changed shape
only:
- `take_aside` on Linux is `move_aside` then `hold_aside`, with the same error for a failed hold.
- `HeldAside::move_noreplace` and `HeldAside::keep` are `move_noreplace` / `keep_as_copy` of the
  same path.
- `back_after`, `aside_back`, `move_back` and `back_from_aside` take the held aside, which on Linux
  is that path. The same calls happen in the same order, test injections included.
- `keep_as_copy` is the same loop, factored into `copy_names`.
- `aside_path` builds the same name directly instead of from a temp name.
- `exists_here`, `is_dir_here` and edit.rs's `stat` are the old `Path::exists`, `Path::is_dir` and
  `fs::metadata`.
- `Vault::take_kept_copy` is always `None`, so the bridge replies as before.
- The new folder's refresh is inside the scope of an `Anchor` that holds nothing on Linux.

The Linux staging, publishing, replacing, exchange, sweep, recovery and temp-name code is
unchanged (`#[cfg(not(windows))]`). Linux `cargo test` runs the same tests as r5, all passing.

### Gaps

- None of the Windows tests have run on Windows; they compile for both Windows targets.
- The search index still reads by path after a change; a path through a link or junction is
  dropped, but the check can be raced.
- A folder spelled by another name than the vault path (8.3 short name, another mapping) is not
  recognized as held, and a change there is refused rather than made.
- An empty held folder can be turned into a junction where it stands. A change through its handle
  still lands in the folder itself, and later path reads through it are redirected.
- A file Grove publishes can have its timestamps changed by a program that opens it for
  attributes only (outside the sharing rules) before the receipt is used.
- The case where `replace_keeping` cannot make any copy (`Kept::Aside`) is not covered by a test.
  It needs all 50 copy names of one minute taken.
- Linux keeps the unbased-save gap from r5, as the brief asked.

## Review r7 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r7.md` (static, of fb78ee0). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 356 passed, 0 failed, 7 ignored; r6's 362 test names plus `listings_with_identities_parse_both_layouts`; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

**Blocker 1, File recovery staging.** On Windows, `history.rs` no longer makes a temp with full
sharing and moves it by name. The new `stage_bytes` creates each snapshot and record temp with
`Dir::create_held` (`win::create_held_at`: created only while the name is free, never through a
link, read/write/`DELETE` access, sharing reading only). It writes and flushes through that
handle and keeps it until the end. `Dir::publish` renames the open file by handle relative to
the history folder (`win::rename_handle`). A numbered snapshot (`write_text_snap`) is published
without replacement: if its number is taken (a file appeared there after the number was picked),
it tries the next number, and the file already there stays. A record (`write_bytes`, the
`.meta`/`.time` files Grove alone owns) still replaces, but only through the held handle. Every
failure disposes of the held temp through its handle, so a cleanup never removes another file.
`preserve` returns only once the snapshot is in place, and the restore's callback releases the
aside it displaced only after that. Tests (Windows only, compiled, not run):
`a_preserved_snapshot_is_held_until_published_and_never_replaces_one_on_windows` (history: from
the new `history-staged` step the temp cannot be written, renamed or deleted, and a snapshot
planted at its number stays while the text goes to the next) and
`a_restore_stores_the_version_it_displaces_without_replacing_a_snapshot_on_windows` (vault: the
same through `write_note_expected`'s callback with the real `history::preserve`; the planted
snapshot stays, the displaced version is at the next number, and the note is restored).

**Blocker 2, the gap in recursive deletion.** `win::remove_tree` now opens the selected entry once
(`DELETE`, no-follow, folders shared for reading and writing only, so not movable or deletable by
others) and uses that handle for both the kind check and the removal. No existence probe by path
is made first: the permanent delete on Windows skips `exists`, and a `NotFound` from the open
gives the same "no such file" message. Each folder's children are listed with their identity
(`win::list_ids_at`: `FileIdExtdDirectoryInformation`, or `FileIdBothDirectoryInformation` where
the file system lacks it). Each child is then opened relative to the pinned folder and its file
ID compared with the listed one; a mismatch fails the whole delete with "changed after Grove
listed it; it was left as it is", before anything is done to that child. Test (Windows only,
compiled, not run): `a_folder_deleted_for_good_cannot_be_moved_while_it_is_emptied_on_windows`
now also moves `G/b` out from the new `pinned-listed` step (after the listing) and puts another
tree at `G/b`. The delete fails, the new tree is intact, and so is the moved-out folder.

**Blocker 3, File recovery cleanup reopened children by name.** On Windows, `clear_contents`,
`same_dir` and the name-based `unlink`/`rename_child`/`rename_noreplace`/`exchange`/`create_new`
of the Windows `Dir` are gone (not compiled there). Moving a note's history after a rename opens
the old folder once with `Dir::pin_dir_child` (held, no-follow, not movable or deletable by
others), compares its identity with the folder it was resolved as, then empties and removes it
through `Dir::remove_pinned` (the identity-checked `win::remove_children`, then disposal of the
pinned handle). `clear_locked` does the same. `remove_empty` lists with identities, pins each
child against its listed identity (`win::pin_folder_at`), recurses through the pin and disposes
it when empty. Every "classify, then unlink by name" site (pruning snapshots, expiry, obsolete
records, pending-time copies, sweeping temps) now calls `Dir::remove_file`, which on Windows is
`win::remove_file_at`: one no-follow `DELETE` open; folders and links are left; the file removed
is the one opened. On Linux `remove_file` is the same `unlinkat` as before. The renames that
move a note's history after a rename or merge it into another (each made only after finding the
destination name free) no longer replace on Windows: an entry that appears there in between makes
the move fail and stays.

**Blocker 4, registry keys two folders share.** The held-folder registry still finds a folder by
the spelling of its path, but now records each held folder's file ID. A spelling that two held
entries with different IDs share (`Work` and `work` in a case-sensitive folder) is ambiguous.
`held_folder` refuses it ("names two different folders held for this change (names that differ
in case only); nothing was done"), and `is_held`/`change_at` treat it as not held and refuse the
change. So a move from `Work/A.md` to `work/B.md` is refused rather than made from either folder.
A spelling that is not registered but that reaches a held folder (8.3 name, other drive mapping,
a link outside the vault to a vault folder) is now refused by identity: `change_at` opens the
folder and each ancestor by path and compares file IDs with the held ones (`aliased`). This check
goes by path and is documented as raceable. Tests (Windows only, compiled, not run): the case-only
rename test now also makes `cs/Work/A.md` and `cs/work/A.md` and checks that the move to
`cs/work/B.md` is refused with both notes unchanged and no `B.md`. The registry test checks that
a folder made through a junction outside the vault to the held `Sub` (directly or below it) is
`PermissionDenied`.

**Should-fix 1, leaf identity in startup cleanup.** The sweep and the aside recovery now list each
held folder with identities. A temp is removed through `FolderHold::remove_listed_file`, which
opens it no-follow with `DELETE` and removes it only when its file ID is the listed one. An aside
is judged only when the hold taken on it (`HeldAside::is`) is the listed file; otherwise it is
`Left`. The Windows machine tag is now `w` plus 16 hex digits of a 64-bit FNV hash of the
`MachineGuid` registry value and `COMPUTERNAME`, read with `RegGetValueW` from advapi32 (no
crate). If the GUID cannot be read, there is no tag, and no temp or aside is taken as this PC's.
Windows temps are now named `.{name}.{pid}.{nanos}.{tag}.grove-tmp`. Linux's parser
(`temp_owner`) wants digits in the tag's place and so never takes one for its own, and the
Windows parser (`temp_parts`) wants the `w` tag, so it never takes a Linux, legacy or r6 name.
Tests (Windows only, compiled, not run): `the_sweep_leaves_temps_it_cannot_tell_are_its_own_on_windows`
now uses the new form for another PC's temp, leaves Linux-style and r6-style names, leaves a dead
temp replaced between the listing and the open (from the `listed` step), and leaves an aside
replaced the same way (`Recovered::Left`, the replacement intact). WINDOWS.md's temp paragraph
states the conditions: PCs cloned from one image with the same computer name cannot be told
apart, and a renamed PC leaves its earlier temps.

**Should-fix 2, path-following decisions.**
- New notes (`create_note`) and attachments (`put_file_bytes`) check for an existing entry with
  `exists_here`/`is_dir_here`, which on Windows look at the entry itself relative to its held
  folder (not through a link).
- A case-only rename now takes the hold on the destination folder before the check, and the check
  (`win::same_entry`) opens both names no-follow relative to their held folders and compares file
  IDs.
- A path that reaches a held folder by another name is refused by identity (blocker 4).
- `stage_held` refuses an unheld vault folder (`win::check_change`) before `create_dir_all`, so a
  refused change makes no folders.
- The index refresh after a change still reads by path; WINDOWS.md (the folders paragraph) says
  so, and the gaps list it.

**Should-fix 3, retained locations reported.** Every version a Windows change keeps is now
recorded on the thread that made it (`fsutil::take_kept`: a conflicted copy from
`HeldAside::keep`, or the hidden aside when no copy could be made). `Vault::take_kept` drains them
after each change and returns them as relative paths: a copy (indexed at once) or an aside. This
replaces r6's single `take_kept_copy`. The bridge (`lib.rs`) takes them after every
`write_note` and `set_property` call, whatever the outcome (saves with or without a base,
restores, conflicts, property-edit retries). It announces each copy to every window as
created (`announce_kept`), except the copy the reply itself already names, and logs a hidden
aside's path. A based (editor) save whose byte-only change cannot be copied now replies
`BasedWrite::Kept` with the hidden aside's path, so the editor names it. A save without a base has
no reply field for a path, so its aside is logged. WINDOWS.md says when the next open keeps or
removes such an aside. Tests (Windows only, compiled, not run): a new `keep-copy` test injection
fails `HeldAside::keep` as if every copy name were taken. The save-with-no-base test checks that
the aside's name reaches the caller once and holds the other version. The byte-only based-save
test checks that the editor gets the aside's name and the aside holds the exact `\r\n` bytes. The
copy-named-once test uses `take_kept`.

**Should-fix 4, settings staging.** On Windows `config_io::write` now refuses a replacement with a
base (`Some(Some(_))`, which needs the exchange Windows lacks) before anything is staged. Its
temp is made with `Dir::create_held` (exclusive, held, sharing reading only), written and flushed
through that handle, then published by handle: replacing for an unbased write, no-replace for a
new file. Every failure disposes of the temp through the handle, so a name collision during the
exclusive create fails without removing anything. The Windows temp is named by
`fsutil::temp_name` (with the machine tag). `sweep_own_temps` on Windows removes only dead temps
with this PC's tag for that file, through `Dir::remove_file`. The Linux staging, exchange and
sweep are unchanged (moved into `#[cfg(not(windows))] replace_exchanging` without edits). Test
(Windows only, compiled, not run):
`a_settings_write_holds_its_temp_and_sweeps_only_its_own_on_windows`.

**Nit 1, tests.** The in-place junction test reads what each converted folder holds through a
handle opened on it before the conversion. A rename that went through must have put `mine\n` in
`dest`, and a refused one put nothing there. A create that went through must have put `new\n` in
`empty/B.md`, and a refused one left that folder empty, with no temp. The startup sweep's junction
test plants `fsutil::dead_temp("A.md", 5)`, a temp this PC's sweep would remove.

**Nit 2, documentation.** The `Anchor` doc (fsutil.rs), the registry and `FolderHold` docs (win.rs)
and WINDOWS.md's folders paragraph now say how a held folder is found: by spelling (case, slashes,
trailing separator, `\\?\` ignored). They also say that a spelling two held folders share is
refused, and that another name for a held folder is refused by an identity check that goes by
path. The property-edit paragraph now says a note Grove cannot hold is left where it is (hold
first), and the save's list says the same for the first step. New WINDOWS.md paragraphs cover File
recovery's own folder and settings staging. The permanent-delete paragraph covers the root opened
once and the per-child identity check. The temp paragraph covers the machine tag and its limits.

### Linux unchanged

Every Windows change is behind `#[cfg(windows)]` or `cfg!(windows)`. Shared code changed shape
only:
- history: the classify-then-unlink sites call `Dir::remove_file`, which on Unix is
  `self.unlink(name, false)`, the same call as before. `clear_contents`, `remove_empty`,
  `same_dir`, `write_bytes` and `write_text_snap` are the same code under `#[cfg(not(windows))]`.
- config_io: steps 4 onward of `write` moved unchanged into `replace_exchanging`, with `nanos`
  passed in. The temp name, staging, refusal and sweep are the same lines under
  `#[cfg(not(windows))]`.
- fsutil: `temp_path_for` builds the same Linux name through `temp_name`. `machine_tag` and
  `aside_parts` accept the same forms on Linux (8 hex digits or `unknown`). `take_kept` always
  returns nothing, `stage_held`'s new check does nothing (nothing is held), and the
  directory-record parser is not used outside its test.
- vault: `take_kept` is always empty, so the bridge's replies are the same.
  `rename_path`, `delete_path`, `create_note` and `put_file_bytes` keep their Linux order and
  probes (`exists_here`/`is_dir_here` are `Path::exists`/`is_dir`).
- lib.rs: the closures return the kept list beside the result, and `announce_kept` gets an empty
  list on Linux.

Linux `cargo test` runs r6's 362 tests plus one new Linux test,
`listings_with_identities_parse_both_layouts` (parsing both directory-record layouts), all
passing.

### Gaps

- None of the Windows tests have run on Windows; they compile for both Windows targets.
- The check that refuses another name for a held folder opens the path's folders by path, so it
  can be raced. A spelling that reaches a held folder through a link created after the check is
  not caught there (the change itself still goes through held handles).
- The search index's reads after a change still go by path (they skip a path through a link or
  junction, but can be raced).
- File IDs are required: on a file system that gives none, holding a folder, sweeping, recovery
  and deleting for good fail (closed) rather than going by name.
- A save without a base that keeps a version at a hidden aside can only log that name; the page
  has no place to show it. The next vault open keeps it as a copy when it can.
- On Linux, `config_io`'s exclusive create of its temp still unlinks that name on a failure after
  a collision. This is the pre-existing behavior; the brief keeps Linux the same.
- Two PCs cloned from one Windows image with the same computer name share a machine tag.

## Review r8 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r8.md` (static, of 2fa07de). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 356 passed, 0 failed, 7 ignored; the same 363 test names as r7; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

**Blocker 1, a history merge could erase what it never moved.** On Windows, moving a note's
history after a rename (`relocate_in`) pins the old folder once (`Dir::pin_dir_child`: `DELETE`,
no-follow, not movable or deletable by others) and never reopens it by name. When the new name
has no history, the pinned folder is moved through its handle. A case-only rename compares the
destination's identity, read with an attribute-only open (`win::key_at`), with the pinned
folder's, and renames through the handle. Otherwise `merge_moving` lists the old folder with
identities and handles each entry it listed:
- a folder is pinned and checked against its listing (`win::pin_folder_at`), then moved by handle
  or merged the same way and removed through its handle only once empty (`win::dispose_if_empty`);
- a file of File recovery's is held (`win::hold_file_at`: read and `DELETE` access, sharing reading
  only, checked against its listing), then moved by handle or read through the hold and merged;
- anything else (a link, a file that is not File recovery's) is left.

The holds of merged files are removed only after the loop, each through its hold, and the old
folder is removed only if it is empty: a file put there meanwhile stays, and so does the folder.
Test (Windows only, compiled, not run): `a_merged_history_removes_only_what_it_merged_on_windows`
(at the new `history-merged` step a merged snapshot cannot be written, renamed or removed, and a
snapshot added after the listing is left in the old folder with that folder).

**Blocker 2, maintenance removed replacements.** On Windows:
- promoting, expiring and clearing a pending version hold `pending.snap` from before it is judged
  (`take_pending`: read and `DELETE`, sharing reading only) and remove it through that hold;
- a merge replaces a destination's `pending.snap` only as the body it read (`replace_held`: the
  body stays held from the read, a new body is staged, the old one disposed through the hold and
  the new one published without replacement), so what it kept as a snapshot is what it replaced;
- pruning records each charge's folder and file identity when it counts them, checks the folder
  after reopening it, and removes the file only if it is still the one counted
  (`win::remove_file_keyed`, which refuses without a usable identity);
- expiry and accounting walk the listing with identities (`Dir::open_listed_child`);
- `remove_empty` skips a folder another handle has open (a sharing violation) instead of failing;
- File recovery's temps are now `.{name}.{pid}.{PC tag}.tmp`, and the sweep removes only this PC's
  whose process is gone, each checked against its listing.

`WINDOWS.md`'s File recovery paragraph says this, and that the small time records (`clock`,
`pending.at`, `pending.due`) are still replaced and removed by name. Tests (Windows only, compiled,
not run): `a_pending_body_is_held_from_its_read_until_it_is_removed_on_windows` (new
`pending-held` step) and `the_history_temp_sweep_takes_only_this_pcs_dead_temps_on_windows` (a
live one, another PC's, an untagged and a pre-r8 one stay).

**Blocker 3, a restore's safeguard could land in a detached folder or be pruned.** History folders
on Windows are now opened with `win::hold_folder_at` (sharing reading and writing, not deletion),
and each `Dir` keeps its parent open (`up: Option<Rc<Dir>>`). The whole chain from the drive to
the note's history is held while File recovery works, so no folder in it can be moved out from
under the write. `preserve` on Windows keeps the snapshot that holds the displaced text held until
it returns. That snapshot is the newest one, read through its hold (`newest_held`), when it is
within the retention and holds that text; otherwise it is a new one written and kept held
(`write_text_snap_held`). Pruning gets its identity and keeps it whatever the budget
(`prune_notes_keeping`). The restore releases its aside only after `preserve` returns. Test
(Windows only, compiled, not run): `a_restore_safeguard_stays_held_attached_and_unpruned_on_windows`
(at the new `history-safeguard` step neither the note's history folder nor `notes` can be moved and
the snapshot cannot be written or removed; with a zero budget the safeguard stays and the older
snapshot goes).

**Blocker 4, missing identities.** `win::usable_id` rejects 0 and all-ones identities.
`key_of`/`file_key` turn a missing or placeholder identity into one actionable `Unsupported`
error (`no_ids`): the drive or share reports no usable file ids, keep the vault on NTFS or ReFS
or a share that reports them, nothing was changed. `list_ids_at` maps the "not supported" errors
of a listing to the same error. `win::is_listed` requires a usable listed identity and equality,
and every destructive comparison goes through it: `Held::is`, `remove_children`, `pin_folder_at`,
`hold_file_at`, `FolderHold::descend`, `remove_file_keyed`. History's `ident` is now the 128-bit
`win::Key` (`file_key`), not the legacy 64-bit index, for the merge, the case-only check, pruning
and the safeguard. Test (Windows only, compiled, not run): `placeholder_ids_are_not_identities`.

**Should-fix 1, rename and trash.** On Windows `rename_path` and the move to the trash open the
source once (`win::take_entry`: `DELETE`, no-follow, sharing reading and writing only), then check
case-only renames against that handle (`win::is_entry`) and move it through the handle
(`win::rename_open`, no replacement). There is no `exists` probe first; `NotFound` from the open
gives the same "no such file". `open_pinned` (permanent delete) is now one open with no kind flag,
so the gap between a folder-only attempt and a file retry is gone. Test (Windows only, compiled,
not run): `a_rename_and_a_trash_move_the_entry_they_checked_on_windows` (at the new `entry-taken`
step neither source can be renamed or deleted by another program).

**Should-fix 2, substituted entries at startup.** `FolderHold::descend` now takes the listing and
checks the folder opened against its listed identity (`changed()` otherwise), so the vault-open
walk (recovery and the temp sweep) and the `.obsidian` sweep (`config_io`'s `sweep_own_temps`
through `Dir::listed`/`remove_listed_file`) act only on the entries they listed. The history temp
sweep checks PC and process (Blocker 2). Test (Windows only, compiled, not run):
`the_startup_walk_skips_a_folder_replaced_after_its_listing_on_windows`.

**Should-fix 3, an attachment replacement.** `put_file_bytes` on Windows holds the file it found
(`win::hold_file`) when the caller asked to replace, then `fsutil::publish_over` stages the new
bytes, removes the held file through its hold and publishes without replacement. When nothing was
there, it publishes without replacement (`publish_noreplace`), and a file that appeared first
gives "already exists". Grove's own settings files still overwrite. Test (Windows only, compiled,
not run): `an_attachment_replacement_replaces_only_the_file_it_found_on_windows`.

**Should-fix 4, path-based decisions.** `hold_folders` now checks the registry for an ambiguous
spelling before it makes a missing folder, so a refused move leaves no new empty folders.
`WINDOWS.md`'s folders paragraph lists what still goes by path: the vault folder's own check when
it opens, the path checks a property edit and a move make before they hold anything, the trash's
choice of a free name, the index's reads after a change and reads outside a change.

**Should-fix 5, kept outcomes.** `vault::take_kept` returns `KeptAt::Copy` (a visible conflicted
copy), `KeptAt::Aside` (a hidden aside kept because no copy could be made) or `KeptAt::Left` (an
aside that matched what Grove read but could not be removed). The latter two come from the new
`fsutil::retire`, which replaces the four `let _ = held.remove()` sites. `announce_kept` sends a
create event only for a `Copy` and logs `Aside` and `Left` with distinct messages. A save without a
base that keeps the displaced version only at a hidden aside is `BasedWrite::KeptHidden`: the
reply is `WriteOutcome::KeptHidden`, other windows get a modify event, and no create event is
sent for the hidden path. The vault tests check each case.

**Should-fix 6, compatibility.** `WINDOWS.md` has a new paragraph on drives and shares without file
ids: which operations refuse (every vault change, permanent delete, File recovery, the vault-open
cleanup, which only logs) and what the error says. The temp paragraph now states that temps from
Windows builds before the PC tag can match a Linux Grove's cleanup, and that pre-r7 asides are no
longer recognised.

**Nits.** The vault junction test's create branch asserts the expected refusal (a reparse-point
or privilege error, `os error` 1920, 1921 or 4390-4395) instead of accepting any error. The
`FolderHold` registry docs describe a folded-spelling lookup with collision detection among
registered handles.

### Linux unchanged

Every Windows change is behind `#[cfg(windows)]` or `cfg!(windows)`. Shared code changed shape
only:
- history: `preserve`, `relocate_in`, `move_history`, `promote_one`, `prune_notes`,
  `expire_tree`, `account_tree`, `clear_pending`, `merge_file`, `merge_dirs`, `parent_rel` and
  `sweep_tmps` are the same code under `#[cfg(not(windows))]`. The temp name is unchanged there.
- fsutil: `retire` on Linux is `let _ = held.remove()`, the call it replaces. `Kept::Left` and
  `publish_over` are Windows only.
- vault: `take_kept` is still always empty on Linux, so the bridge's replies are the same.
  `delete_path`'s check is `!cfg!(windows) && !exists_here`, the same as before on Linux.
  `rename_path` and `put_file_bytes` keep their Linux probes and `fs::rename`/`atomic_write`.
- lib.rs: `KeptHidden` is never produced on Linux, and `announce_kept` gets an empty list.

Linux `cargo test` runs the same 363 tests as r7, all passing; every new test is Windows only.

### Gaps

- None of the Windows tests have run on Windows; they compile for both Windows targets. The
  junction test's expected error codes are a guess at what an unprivileged junction creation
  returns.
- Holding the history chain means another program that has a folder in it open with delete access
  makes File recovery fail. Grove's own `DELETE` opens on a held folder fail too: `remove_empty`
  skips such folders, and relocate pins the old folder instead of opening it.
- Between `preserve` returning and the restore releasing its aside, the safeguard is no longer held.
- `publish_over` removes the old attachment before publishing the new one: if that last step
  fails, the error says so, but the old file is gone.
- File recovery's `clock`, `pending.at` and `pending.due` and the obsolete-metadata cleanup
  (`drop_obsolete_meta`) still go by name, checked by type only.
- The alias check for a held folder and the index's refresh after a change go by path.
- Temps from pre-r8 Windows builds (history) and pre-r7 asides are left; r6-format Windows temps
  can match the Linux cleanup's parser.
- Drives and shares without usable file ids refuse every change; the vault-open cleanup only
  logs.
- Where the legacy disposition fallback is used (file systems without POSIX delete), a removed
  file's name can stay "delete pending" until its last handle closes.
- Two PCs cloned from one Windows image with the same computer name share a machine tag.

## Review r9 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r9.md` (static, of 7760e33). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 356 passed, 0 failed, 7 ignored; the same 363 test names as r8; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

**Blocker 1, a merge could remove the last copy of a source revision.** On Windows, `merge_held`
now returns, with the source hold, the holds of the destination files that keep its text:
- for an equal numbered snapshot, the destination snapshot is held (`hold_file_at`) and read
  through that hold;
- for a collision with different text, it is the new snapshot, still held from
  `write_text_snap_held`.

`merge_moving` keeps these guards until every source has been disposed. A destination copy that
another program has open (a sharing violation) leaves that source file, and so its folder, where
they are. The pending body is merged by `merge_pending` (Should-fix 1), which also keeps its
destination copies held: the equal body, the snapshot that keeps the replaced destination body
(`newest_held` or a new one), and the new body from `replace_held`. Test (Windows only, compiled,
not run): `a_merge_holds_the_destination_copy_until_the_source_is_removed_on_windows`. At
`history-merged`, the matching destination snapshot cannot be written to, removed, or replaced
by a rename.

**Blocker 2, recording and promotion.** Windows has its own `record_locked`.
- It holds `pending.snap` (`take_pending`) before any decision, and takes the ledger's "before"
  size from that handle.
- The duplicate and due branches clear through that same hold. The due branch keeps its new
  snapshot held until then.
- Inside the interval it replaces exactly the held body (`replace_held`), or publishes without
  replacement when there was none (`publish_new`).

`replace_held` no longer removes the old body first:
- it moves the old body through its hold to `.{name}.old.{pid}.{tag}.tmp`;
- it publishes the new body without replacement;
- only then does it dispose of the old one, and if the publish fails, it moves the old one back.

`sweep_tmps` puts such an `.old` temp back once its process is gone, if the name is free.
`promote_one` keeps the snapshot that holds the promoted text (`newest_held` or a new one) held
until the pending body is removed. `WINDOWS.md`'s File recovery paragraph says this and that the
time records remain by name.

**Blocker 3, the restore dropped its safeguard.** The new `history::preserve_guarded` (Windows)
returns a `Safeguard`. It holds:
- the snapshot itself (read and `DELETE` access, sharing reading only);
- the note's history `Dir`, and through it every folder up to the drive;
- a registration of (folder identity, snapshot id) in a process-wide list.

Pruning and expiry, on any thread, skip a registered snapshot (`is_protected`). `preserve` on
Windows is `preserve_guarded(..).map(drop)`. The bridge's restore closure (`lib.rs`, Windows)
pushes each guard into a local vector that drops only after `write_note_expected` returns, that
is after the aside is retired or put back. `prune_notes_keeping` is gone, and its exemption is now
the registry. Test (Windows only, compiled, not run):
`a_restore_keeps_its_stored_version_protected_until_the_aside_is_released_on_windows` (vault). It
uses a new `restore-retire` step just before `fsutil::retire`. There, the snapshot cannot be
written to or removed, the history folder cannot be moved, and `history::maintain` on a zero
budget leaves the snapshot.

**Blocker 4, attachment replacement.** On Windows, `put_file_bytes` with `replace` now calls the
new `fsutil::replace_file`, and `publish_over` and `win::hold_file` are gone.
1. The new bytes are staged first.
2. `take_aside` holds the file and moves it through that hold to an aside name. The hold is the
   existence check: `NotFound` takes the no-replace branch, and the replaced flag comes from it.
3. The new bytes are published without replacement.
4. Only then is the aside retired.

If the publish fails, the aside goes back (`back_after`). If another file took the name, the old
one is kept as a conflicted copy and the error, still "already exists: …", says where. A crash
leaves the aside for vault-open recovery. Tests (Windows only, compiled, not run):
- the updated `an_attachment_replacement_replaces_only_the_file_it_found_on_windows`: at the
  publish, the old file is at its aside, held;
- the new `a_failed_attachment_replacement_puts_the_old_file_back_on_windows`: an injected
  publish failure puts the old file back; a file planted at the name keeps the old one as a copy.

**Blocker 5, `~` names.** On Windows, `preserve_guarded` and `record_locked` now write under
`encode_rel`, where `read`, `list` and `relocate` already look. `adopt_legacy` moves a history an
earlier Windows build wrote under the raw name to the encoded one; it reuses `relocate_in`, so the
move or merge goes through held handles. It runs before `read`, `preserve`, `record` and
`relocate` touch that note. It moves only raw names no encoded name can be: some part starts with
`~` and none starts with `~~` or `~.`. Linux keeps writing the raw name, as before. Test (Windows
only, compiled, not run): `a_tilde_note_history_is_written_where_it_is_read_on_windows` (a new
`~A.md` safeguard is readable; a raw `~F/~B.md` history is read and moved to `~~F/~~B.md`).

**Should-fix 1, pending timestamps.** `merge_moving` skips `pending.snap`, `pending.at` and
`pending.due` in its loop and calls `merge_pending` once after it:
- no source body: the source's times go;
- no destination body: the source body moves through its hold;
- a different destination body: it is kept as a snapshot, then replaced as read;
- in every case with a source body, the destination then gets exactly the source's times (or
  none), and the source times go.

Test (Windows only, compiled, not run): `a_pending_body_merges_with_its_own_times_on_windows`
(destination body without times; after the merge it has the source body and times, and its old
body is a snapshot).

**Should-fix 2, identity classes.**
- `win::file_key` falls back to the 64-bit index only when the 128-bit query says the class is
  unsupported (errors 1/50/87/124) and `narrow_ids_safe` holds. That check uses
  `GetVolumeInformationByHandleW`: the volume's file system must be named and must not be ReFS.
- `list_ids_at` falls back to narrow listings under the same rule.
- The new `win::has_key` compares in the recorded key's class. Pruning's pending check uses it,
  and so does `remove_file_keyed`.
- The safeguard registry compares the folder key (both from `file_key`) and the snapshot id, never
  a listing key against a handle key.
- The `no_ids` text no longer says "nothing was changed": it says Grove stopped there and keeps
  what it finished before.

`WINDOWS.md` now separates the handle ids that every change needs from the listing ids that
deleting for good, vault-open cleanup and File recovery maintenance need.

**Should-fix 3, budget evidence.**
- `account_tree` (Windows) reads each size through `win::listed_len`: an attribute-only open
  checked to be the listed entry.
- A removal that pruning skips (folder gone or changed, file changed, pending busy) marks the
  remembered ledger unknown (`forget_ledger`), so the next full walk counts again.
- `promote_all` on Windows walks the listing and descends only through `open_listed_child`.

**Should-fix 4, access and refusals.**
- `expire_tree` (Windows) reads the pending age from the time records first, opens the body only
  when it has expired, and leaves a busy one.
- `newest_held` treats a busy newest snapshot as absent, so a new snapshot is written.
- Permanent delete opens the entry with `DELETE | FILE_READ_ATTRIBUTES` only. A folder is listed
  through a second handle from `ReOpenFile` (`reopen_listing`), which shares deletion so that it
  does not conflict with the pinned handle.
- `WINDOWS.md` states that a reader without delete sharing blocks attachment replacement, and
  that the restore safeguard makes a concurrent history move or clear fail.

**Should-fix 5, deeper-parent ambiguity.** Before `hold_folders` makes a missing folder, it now
checks every folder this hold has already opened against the registry (`collides`: the same
folded spelling, a different identity). A clash above the missing folder is refused before
anything is made.

**Should-fix 6, stale copy names.** `HeldAside::keep` (Windows) records the copy's identity
(`KEPT_IDS`). `Vault::take_kept` lists a copy only while `fsutil::kept_still_at` finds the same
file at that path; it reindexes the path either way. The bridge announces the reply's own copy as
created only when `take_kept` confirmed it. On Linux `take_kept` is empty and that check is
skipped (`!cfg!(windows)`).

**Nit, junction test.** The error-code list is gone. The create branch now checks:
- the refusal came after the folder was held and converted;
- it is not one of Grove's own earlier refusals (a name taken, two spellings);
- nothing is in the folder or outside the vault, there are no temps, and the note is not listed.

### Linux unchanged

Every Windows change is behind `#[cfg(windows)]` or `cfg!(windows)`. Shared code changed shape
only:
- history:
  - `preserve` on Linux is the same body, now under `#[cfg(not(windows))]`;
  - `record_locked`, `promote_all` and `counted_len` are the same code under
    `#[cfg(not(windows))]`;
  - `read` and `relocate_locked` gain Windows-only lines.
- vault: a test-only `restore-retire` step before two `retire` calls. `take_kept` is empty on
  Linux (`there` is `true`). `put_file_bytes` keeps `atomic_write`.
- lib.rs: the Linux restore closure is the same call. `told_there` is `true` on Linux, so the
  copy's create event is sent as before.

Linux `cargo test` runs the same 363 tests as r8, all passing; every new or changed test is Windows only.

### Gaps

- None of the Windows tests have run on Windows; they compile for both Windows targets.
  `ReOpenFile` on a pinned folder and `GetVolumeInformationByHandleW` are untried there.
- While a restore's safeguard is held, moving that note's history or clearing File recovery fails
  rather than waits.
- File recovery's time records (`clock`, `pending.at`, `pending.due`) are still written and
  removed by name, and promotion and expiry trust them for a pending body's age.
- `record`'s "previous" snapshot and its dedupe against the newest snapshot read by name without a
  hold (the decision only skips a write).
- After a crash inside `replace_held`, the old pending body stays at its `.old` temp until the
  sweep: it is put back if `pending.snap` is free, otherwise removed (the new body was in).
- Raw (pre-r9 Windows) histories of notes whose names start with `~~` or `~.` are left and list
  under another name. `adopt_legacy` can make the encoded parent folders on a read.
- The 64-bit index is trusted on non-ReFS volumes without 128-bit ids (FAT's changes with the
  entry's place).
- A reader that does not share deletion blocks the pending hold, attachment replacement and
  permanent delete of that file.
- A conflicted copy whose identity cannot be read when it is kept is not announced (the watcher
  reports it).

## Review r10 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r10.md` (static, of c423279). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 356 passed, 0 failed, 7 ignored; the same 363 test names as r9; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

**Blocker 1, the crash sweep removed an old pending body.** Windows `sweep_tmps` never removes
a `.{name}.old.{pid}.{tag}.tmp` that `replace_held` left; nothing tells whether its replacement
went in. Once its process is gone, `keep_old_body` holds it, while it is still the file listed,
and moves it through that hold to a numbered snapshot, without replacing anything:
- the number is the file's last-written time in milliseconds (now, if that cannot be read);
- on a taken number it tries the next one, up to 1000 times.

It never goes back to `pending.snap`, whose time records may belong to another body by then.
When it cannot be held or moved, it stays. `replace_held`'s doc says so. Test (Windows only,
compiled, not run):
`an_old_pending_body_left_by_a_stopped_replacement_is_never_removed_on_windows`.
- With `pending.snap` taken by another body, the leftover becomes `5000.snap` (its aged time) and
  the other body is untouched.
- A leftover held open without delete sharing stays where it is.

`WINDOWS.md` says the recovery runs on a later recording, restore or rename of that note's
history, not on a listing or maintenance.

**Blocker 2, expiry could remove a replacement body on its predecessor's age.**
- Recording (Windows `record_locked`, interval branch) now writes `pending.due` and `pending.at`
  before it publishes the body. A stop in between leaves the old body with newer times, never a
  new body with older ones.
- `merge_pending` copies the time records before it moves or replaces the body, and removes the
  source's records last (Should-fix 1).
- Expiry (`expire_tree`) reads the age from the records without opening anything. Only for an
  expired body, it holds the `pending.snap` that its listing saw (`hold_file_at` with that
  listing; a different file there is refused). It then reads the records again while holding
  the body, and removes the body only if it is still expired. Missing, changed, busy or
  unsupported: left.
- Promotion (`promote_one`) holds the body first (busy: left for a later pass) and only then
  reads `pending.due` and the capture time. A body whose capture cannot be read is published
  as of now rather than cleared. The retention branch uses the capture read under the hold.

Test (Windows only, compiled, not run):
`expiry_leaves_a_pending_body_put_in_after_its_age_was_read_on_windows`. A new `expiry-aged`
step fires after the age was read. There a different body, with an equally old modified time,
is renamed over `pending.snap`. Maintenance leaves it.

I first tried binding the age to the body's modified time as well. I dropped it: existing
cross-platform tests use made-up times that a real file time would override on Windows, and the
write order plus the identity hold already cover the race.

**Blocker 3, the duplicate recording let go of its snapshot early.** The duplicate branch of
Windows `record_locked` now uses `newest_held(&note, 0)`. When the newest snapshot holds the new
text, that hold is kept until `clear_pending_held` has removed the pending body. A snapshot
another program has open is not taken as the copy; the text is recorded again. Test (Windows
only, compiled, not run):
`a_duplicate_recording_holds_its_snapshot_until_the_pending_body_goes_on_windows`. At the new
`record-duplicate` step, the snapshot that holds the text cannot be opened for writing or
removed. Afterwards the pending body is gone and the snapshot is intact.

**Blocker 4, a failed restore let an approved version go.** In `restore_moving_aside`:
- `stored_now` is true only when this call itself stored the version set aside (neither `seen`
  nor `approved_hit`, and `preserve` succeeded).
- When the publish is taken, the aside is retired only if `stored_now`, or if `preserve` succeeds
  now. On Windows the bridge's guard keeps that snapshot protected until the call returns.
- Otherwise the aside is kept as a conflicted copy.

Before, a taken publish with `!seen` retired on the strength of the approved list alone. Test
(Windows only, compiled, not run):
`a_failed_restore_keeps_an_approved_version_it_could_not_store_on_windows`. The version on disk
is approved but not the expected one, a third file takes the name at `aside-held`, and
`preserve` refuses. Result: `Conflict`, `preserve` called once, the third file in place, and the
approved text in exactly one conflicted copy.

**Blocker 5, the published attachment was let go before the old one was retired.** New Windows
`fsutil::publish_staged_held` returns the published handle with the receipt; `publish_staged`
wraps it. `replace_file` keeps that handle until `retire(held)` has removed the old file, so the
new file cannot be moved or removed in between. A new test step, `attachment-retire`, sits just
before `retire`. The Windows test
`an_attachment_replacement_replaces_only_the_file_it_found_on_windows` gains a second
replacement. At that step:
- the new file reads back;
- it cannot be removed or renamed;
- the old file is still at its aside.

Afterwards no aside is left.

**Should-fix 1, the merge took the source body by name.** `merge_moving` keeps the `Listed`
entry of `pending.snap` from its listing and passes it to `merge_pending`, which holds the body
only while it is that file (missing, changed or busy: the old folder keeps body and times).
- Order: the time records are copied first, then the body is moved or merged, and the source's
  records are removed last.
- A merge that stops part way can run again: a source with records but no body, whose body
  already moved, only has its records removed, and only while `pending.snap` is still absent
  there.

`WINDOWS.md` describes this.

**Should-fix 2, busy files.**
- Promotion leaves a busy pending body for a later pass instead of failing the listing.
- Expiry leaves a busy numbered snapshot.
- Pruning counts a busy snapshot as skipped, so the total is not remembered, and carries on.
- `WINDOWS.md`:
  - the delete paragraph now says that a folder is listed and emptied through a second handle
    (opened from the first) and removed through the first;
  - the attachment paragraph says that Grove's hold reads the file, so a program that has the old
    file open for writing, or without delete sharing, makes the replacement fail.

**Should-fix 3, accounting.** Windows `account_tree` carries a `complete` flag. It is cleared
when an entry the listing saw cannot be counted as listed:
- `listed_len` returns None for a snapshot or the pending body;
- `open_listed_child` returns None.

`prune_notes` calls `forget_ledger` before its first removal, whenever it chose any, so an error
part way leaves the total unknown, never wrong. At the end it remembers the total only when the
walk was complete and nothing was skipped; otherwise it forgets it.

**Should-fix 4, visible copies.**
- `Vault::take_kept` reindexes a kept copy first and checks its identity (`kept_still_at`)
  after that, so the check is the last step before the reply.
- The attachment command (`enqueue_write_file_bytes`) now drains `take_kept` in the same queued
  job and `write_file_bytes` announces the copies itself, so a later note or property command no
  longer picks them up. The one queue test that unwraps its reply reads the new shape.
- `WINDOWS.md`'s conflicted copies paragraph says that a copy moved between that check and the
  announcement can still be announced under its old name until the watcher reports it.

**Should-fix 5, legacy `~` histories.** On Windows, `list` collects rows through
`collect_marked`, which marks a row that comes from below a raw legacy folder (a part starting
with `~` but not `~~` or `~.`). Each (note, id) pair is listed once, preferring the encoded
row: that is what reading that number returns once `adopt_legacy` has moved the raw history
in. `collect` is Linux-only and unchanged. `WINDOWS.md` now says that the move is refused when
any part of the path starts with `~~` or `~.`, and how the duplicate numbers are listed.

**Nit, junction test.** Windows `stage_held` fires a new `stage-create` test step just before
`create_held`. The junction test counts it, and in its error branch asserts that it fired once,
so the refusal came from the create in the held folder and not from an earlier, unrelated
failure.

### Linux unchanged

Every Windows change is behind `#[cfg(windows)]` or `cfg!(windows)`, with these shared changes:
- vault: `restore_moving_aside` computes `stored_now`. On Linux this function runs only in tests
  (the refused-exchange path), and the one changed case, an approved but unexpected version
  whose publish is taken, now calls `preserve` before retiring. In `take_kept`, Linux's `there`
  is `true`, so the order change does nothing there.
- history: `list` on Linux is the same `collect` call (now `#[cfg(not(windows))]`).
- lib.rs: `enqueue_write_file_bytes` returns the write's result and `take_kept` together, and
  `write_file_bytes` announces them. On Linux `take_kept` is empty, so it announces nothing and
  emits the same event as before.
- fsutil: `publish_staged_held`, `stage-create` and `attachment-retire` are Windows only.

Linux `cargo test` runs the same 363 tests as r9, all passing. Every new or changed test is
Windows only, except `queue_exit`'s one changed unwrap.

### Gaps

- None of the Windows tests have run on Windows; they compile for both Windows targets.
- File recovery's time records (`clock`, `pending.at`, `pending.due`) are still written and
  removed by name. Promotion and expiry trust them once the body is held; a program that
  rewrites them can make a body look older.
- An old pending body left by a crash is kept as a snapshot only when that note's history is
  next recorded, restored or moved (not on listing or maintenance). Its number comes from its
  write time, which can sit among other snapshots.
- A copy moved between `kept_still_at` and the event is still announced under its old name until
  the watcher reports it.
- Raw (pre-r9 Windows) histories with a part starting with `~~` or `~.` are still left, and list
  under the decoded name.
- `record`'s "previous" snapshot write and its check against the newest snapshot still read by
  name without a hold (the decision only skips a write).
- A reader that does not share deletion still blocks the pending hold, attachment replacement and
  permanent delete of that file.

## Review r11 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r11.md` (static, of f796b389). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 356 passed, 0 failed, 7 ignored; the same 363 test names as r10; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

The common cause of Blockers 1, 2 and 4 was that a pending body's times were not tied to that
body. On Windows a pending body's capture and due times now live in one record, `pending.of`:
`"{at} {due} {len} {fnv1a-64:016x}"`, written by `bind_pending` only after the body it describes
is in place.

`bound_times(dir, bytes)` returns the times only when the record's length and seal match the
bytes read through Grove's hold on the body. Everything that judges a pending body by age uses
it. A body with no matching record is "unproven":
- it may be another program's;
- it may be left by a stop between a body and its record;
- it may come from a pre-r11 build, whose `pending.at` and `pending.due` are no longer read.

An unproven body is never removed and never given a record's number. It is kept as a snapshot
under the current time. Windows no longer writes `pending.at`/`pending.due`; they are removed with
their body (`PENDING_RECORDS`). FNV-1a is not cryptographic: it detects substitution and stale
records, not a deliberate forgery of the same length and seal (gap).

**Blocker 1, age authorised deleting the wrong body.**
- Expiry prefilters on the record without opening the body. It then holds the listed body,
  reads it through the hold, and removes it only when `bound_times` proves it past the cutoff.
  A body substituted before or after the listing, keeping the old record, is left, on every
  pass.
- Promotion holds the body, then takes its times only from `bound_times`. A proven body follows
  the old rules: wait until due, remove when past retention, otherwise publish under its proven
  capture. An unproven body is published as a snapshot dated now (or left if larger than the note
  limit).
- The due-minus-interval fallback (`pending_captured`) is now Linux-only.
- A writer that loses the no-replace publish never writes a record, because the record follows
  the body.

Tests (Windows only, compiled, not run):
- `a_pending_body_put_in_place_of_an_expired_one_is_kept_on_windows`: only the body is
  replaced, before maintenance lists anything.
- The r10 expiry fixture's final assertion now checks the body is never deleted: it is kept as
  a snapshot dated that maintenance, and stays through a second pass.

**Blocker 2, partial merges.** `merge_pending` now binds a record only to the body actually
committed, and compares bytes:
- **No body at the destination:** the destination's stray records are removed, the body is
  renamed in no-replace, and its record is bound after. If a competing body wins the name, the
  source is left whole.
- **Same bytes:** the destination keeps the later proven capture. An older source never
  overwrites it.
- **Different bytes:** the destination body is kept as a snapshot first (under its proven
  capture, or now), then replaced with the source body, then the source record is bound.
- The source's records are removed by `merge_moving` only after the source body is disposed,
  and only while the source has no pending body (`remove_pending_records`).

A retry after any stop therefore sees, at worst, an unproven body, which is kept.
`copy_pending_time` is Linux-only. Test (Windows only, compiled, not run):
`a_pending_merge_keeps_the_destination_capture_it_cannot_improve_on_windows`. It covers an older
equal source, and a source whose record is stale (written for other bytes). Both times the
destination's record is unchanged, and maintenance keeps the body.

**Blocker 3, recovery used the file time.** `keep_old_body` now numbers the recovered body from
`now_ms()`, so it is kept for the whole retention from when it was found. The id search starts
there (a test step, `old-body-id`, names the first candidate). The r10 test now checks the id is
at least the start time, and a new test covers the rest:
`a_recovered_pending_body_is_kept_for_the_whole_retention_on_windows`.
- A leftover aged 30 days with a one-day retention survives the same call's pruning.
- With its first number occupied, it takes the next and both stay.
- A `.clock.old` dead temp is removed as an ordinary temp, not taken for history.

**Blocker 4, duplicate recording.** Windows `record_locked` reads the held pending body. If its
record does not prove it, `keep_unproven` keeps it as a snapshot first (or holds the newest
snapshot if that already has those bytes) before any branch reuses or clears the slot. This
covers the duplicate, due and interval branches. A proven body is this note's own earlier capture
and is superseded as on Linux. Test (Windows only, compiled, not run):
`a_duplicate_recording_keeps_a_pending_body_it_did_not_record_on_windows`.
- A body substituted in place becomes a snapshot. As the newest snapshot it makes the save a
  pending version rather than a duplicate.
- A body Grove recorded itself is still dropped.

**Blocker 5, a successful restore trusted the approval.** In `restore_moving_aside` on Windows,
`stored_now` is now attempted for every version that was not the expected one, approved or not.
On a successful publish:
- the aside is retired only if it was the expected version or this call stored it;
- an approved version that could not be stored is kept as a conflicted copy (`held.keep`).

The publish uses the new `fsutil::publish_staged_kept`, which returns the held handle on Windows,
and that handle is dropped only after the aside is retired or kept. `recovery_previous` is now
the body actually set aside, so the queued save's previous text is that body. On a taken
publish, only an expected version gets its first `preserve` there (no second call for an
approved one). Test (Windows only, compiled, not run):
`a_restore_keeps_an_approved_version_it_could_not_store_on_windows`. Result: `Saved`, one
`preserve` call, the restored text in place, and the approved text in exactly one conflicted
copy.

**Blocker 6, pruning acted on a stale file.**
- Windows `account_tree` records each charge's size and last-written time (`Charge::stamp`)
  through the new `win::listed_meta` (attributes-only, checked against the listing).
- A pending body is sorted by its record's capture. One with no record sorts as newest
  (`u64::MAX`).
- Removal holds the file with `hold_file_at`, which shares reading only, so writers are
  excluded. It then requires the same identity and the same stamp. A pending body also needs
  `bound_times` to prove the capture it was sorted by. Anything else is skipped, and the total
  is forgotten.
- The numbered removal no longer uses `remove_file_keyed`'s write-sharing open.

Test (Windows only, compiled, not run):
`pruning_leaves_a_snapshot_rewritten_after_it_was_counted_on_windows`. At the new `prune-chosen`
step the counted snapshot is rewritten in place, and it survives.

**Should-fix 1, fixtures.** Covered by the tests above: the second-pass expiry assertion,
substitution before the first listing, stale records after a partial merge, and a recovered body
with an old file time.

Shared tests that planted a pending body by hand now use `plant_pending`, which writes the same
`pending.snap`/`pending.at`/`pending.due` as before, and on Windows also the binding record. One
merge test checks `pending.of` on Windows instead of `pending.at`/`pending.due` (its Linux
assertions are unchanged under `cfg(not(windows))`). The r10 merge-times test now checks
`pending.of`.

**Should-fix 2, leftovers outside housekeeping.**
- Every Windows maintenance or listing walk now runs the sweep in each folder it visits
  (`sweep_found` in `expire_tree`), so leftovers are retried there too.
- One that cannot be held or moved is logged (`eprintln!`) and stays.
- Only the exact stem `pending.snap.old` (r9 and r10 names) or `pending.snap.old-{n}` is
  recovered (`is_old_body`).
- `replace_held` now names each aside with a per-call counter, so a leftover never blocks the
  next replacement in that process.

**Should-fix 3, busy numbered files in listing.** Windows `collect_marked` walks `list_ids_at`
and reads sizes through `listed_len` (attributes-only). `file_len` is now Linux-only.

**Should-fix 4, ledger order.**
- Windows `scan_locked` calls `forget_ledger` before expiry, promotion and recoveries; pruning's
  full walk makes the total known again.
- Recording's due branch counts the new snapshot right after it is published.
- Sweeps from recording, preserve and relocation forget the total when they recover a body
  (`sweep_tmps(dir, root)`).

`adopt_legacy` and Windows `relocate_in` take the history root for this.

**Should-fix 5, legacy ids.** `merge_moving` now moves every snapshot whose number the
destination lacks before any colliding one. A collider's fresh number can then never be a number
another raw snapshot still had, and an advertised raw id reads the same version after adoption.

**Should-fix 6, lossy merge.** Numbered and pending merges now compare and copy exact bytes:
- `read_held_bytes` reads from the start through the hold;
- `write_snap_held` takes bytes;
- `newest_held` returns bytes.

**Nit.** The doc comment of `restore_moving_aside` now describes expected and approved versions
on both the success and failed-publish paths.

### Linux unchanged

Every production change is behind `#[cfg(windows)]` or is a Linux no-op:
- history:
  - `pending_captured`, `copy_pending_time` and `file_len` only gain `#[cfg(not(windows))]`;
  - `drop_obsolete_meta`'s list is the same on Linux;
  - `relocate_locked` calls the same Linux `relocate_in`.
- fsutil: `publish_staged_kept` on Linux is `publish_staged` with `None`.
- vault: `restore_moving_aside` runs on Linux only in tests (the refused-exchange path).
  - `trust_approved` (`!cfg!(windows) && approved_hit`) keeps Linux's rule there: an approved
    version is not stored again and is retired. The first run of the Linux suite showed this was
    needed: `a_restore_without_an_exchange_moves_the_note_aside_and_judges_it` asserts "a text
    the editor already holds is not stored again".
  - The published handle is `None` on Linux.
  - `recovery_previous` is now the set-aside body (on Linux too, for that test-only path).

Tests:
- `plant_pending` writes the same files on Linux.
- The one shared merge test keeps its Linux assertions.

Linux `cargo test` runs the same 363 tests as r10, all passing.

### Gaps

- None of the Windows tests have run on Windows; they compile for both Windows targets.
- `pending.of` binds times by length and a 64-bit FNV-1a seal, not a cryptographic hash, and is
  written by name.
- Pending bodies from earlier builds (no `pending.of`) are kept as snapshots dated when they are
  first judged, instead of keeping their recorded age.
- While recording is off, an unproven pending body is neither promoted nor expired; it waits.
- A leftover body that stays busy, carries another PC's tag, or belongs to a reused PID stays
  hidden, and is only logged. There is no global bound on such leftovers.
- `clock`, `pending.of` and the shared temps are still written and removed by name, and a busy
  `pending.of` makes that maintenance pass fail.
- A same-size rewrite that also restores the counted last-written time before pruning holds the
  file can still pass the stamp check.
- Raw (pre-r9 Windows) histories with a part starting with `~~` or `~.` are still left.
- A reader that does not share deletion still blocks the pending hold, attachment replacement and
  permanent delete of that file.

## Review r12 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r12.md` (static, of f389d4a1). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 356 passed, 0 failed, 7 ignored; the same 363 test names as r11; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

As the brief asked, Windows File recovery now follows two simple rules.

1. **A record proves only the file it names.** `pending.of` is now
   `"{at} {due} {len} {seal} {file identity}"`.
   - `bind_pending` takes the open body and writes its `win::file_key`, as text through the new
     `Key::text`/`Key::parse`.
   - `bound_times(dir, bytes, body)` accepts the record only when it names that very handle's
     identity (`has_key`; an unreadable identity counts as no match), with that length and seal.
   - An r11 record, which names no file, proves nothing.
2. **Unproven input is kept as of when it is found.**
   - Its snapshot is dated now.
   - An existing snapshot with the same bytes may stand in only when it is no older than that
     date. `newest_held(dir, cutoff)` is called with that date.
   - Promotion dedupes against a snapshot only when it is no older than the capture it
     publishes.

Removals by pruning and expiry now also check the file's `ChangeTime`, which fails closed.

**Blocker 1, stale records and identical bytes.** A new file with the same bytes, and a record
replayed from an earlier capture, name another file identity. The body is unproven and is kept as
a snapshot dated the maintenance pass. This also covers a recording that stopped after publishing
a body while an older matching record was still there. Test (Windows only, compiled, not run):
`a_record_proves_only_the_file_it_was_written_for_on_windows`. It covers identical bytes in a new
file, and an earlier record put back over a later body rewritten to its bytes.

**Blocker 2, merge pairings.** `merge_pending`:
- **Equal bytes:** with both bodies proven, the destination keeps the later capture, bound to its
  own file. With either unproven, the destination's records are removed (new `remove_records`).
  The one copy left is then unproven and is kept as of when it is found, never under the other
  side's older capture.
- **Different bytes:** the displaced destination body is kept as a snapshot under its proven
  capture, or now. The destination's records are removed before the replacement, and the
  source's proven record is bound to the new file. A record that names the source's bytes can
  never become the new body's, because it names another file.

Tests (Windows only, compiled, not run):
- `a_pending_merge_never_ages_an_unproven_body_on_windows` covers three pairings: an expired
  proven source over an unproven destination, the reverse, and an unproven source over a
  destination whose record names the source's bytes. After the relocations and one maintenance
  pass with a one-day retention, each body survives.
- The r11 test `a_pending_merge_keeps_the_destination_capture_it_cannot_improve_on_windows` keeps
  its both-proven case. Its stale-source case now expects no record and a snapshot dated the pass.

**Blocker 3, folding into an expired snapshot.**
- `keep_unproven` reuses the newest snapshot only when its number is no older than now.
- Promotion and the merge's displaced-body snapshot use their capture as the cutoff.

Test (Windows only, compiled, not run):
`an_unproven_body_is_never_folded_into_an_expired_snapshot_on_windows`. An unproven `Q` sits beside
an identical, expired `Q` snapshot, and is found once by recording and once by promotion. Both
leave a `Q` snapshot numbered from now.

**Blocker 4, in-place rewrites.**
- `DirRecord` and `win::Listed` now carry the listing's `ChangeTime` (offset 32 in both record
  classes). `win::change_time` reads it through a handle.
- Pruning's `Charge::stamp` is (size, listed change time), and `stamp_of` fails closed (`None`
  matches nothing).
- Expiry of a numbered snapshot now holds the file with `hold_file_at`, which keeps writers out
  and checks it is the file listed. It removes the file only when the held change time equals
  the listed one.

A same-size rewrite with its last-written time put back moves the change time, so it is left by
both. Test (Windows only, compiled, not run):
`a_same_size_rewrite_with_its_old_time_is_never_removed_on_windows`. It covers pruning (rewritten
at `prune-chosen`) and expiry (rewritten at the new `expiry-snap-listed` step), and checks that an
untouched expired snapshot is still removed.

**Should-fix 1, approved-restore fixtures.**
- The new test helper `approved_restore` writes the approved version at `before-aside`, after
  the version check, so the fixtures reach the aside branches.
- `a_restore_keeps_an_approved_version_it_could_not_store_on_windows`: `preserve` fails and the
  publish succeeds. The restore is `Saved` and the approved text is kept in one copy.
- `a_failed_restore_keeps_an_approved_version_it_could_not_store_on_windows`: `preserve` fails and
  the publish is taken. The restore is a `Conflict`, with one copy.
- New `a_restore_stores_an_approved_version_and_holds_the_restored_note_on_windows`: `preserve`
  succeeds. At `restore-retire` the restored note cannot be opened for writing or removed, and
  no copy is left.

**Should-fix 2, partial merge retry.** `merge_moving` has a test-only injected failure,
`history-dispose`, after the destination is written and before the source is disposed. The new
test `a_pending_merge_stopped_part_way_runs_again_on_windows` faults and then retries two cases:
an equal-bytes merge, and a move into a history with no pending body. Both end with the source
gone, the destination's record unchanged (or the moved one), and the body kept by maintenance.
Same-size rewrites with the old mtime: see Blocker 4.

**Should-fix 3, budget selection.** Windows `prune_notes` now walks the charges oldest first and
tries each over-budget removal as it chooses it (`remove_charge`). One that is left (protected,
busy, changed, or a pending body no record names) stays counted, the next one is tried, and the
total is not remembered.

**Should-fix 4, leftovers.**
- `sweep_found` now recovers any `.pending.snap.old*` (`old_body_owner`, `is_old_body`) unless it
  belongs to another live process on this PC. That includes this process's own (File recovery
  works under one lock, so none is in flight during a sweep), dead processes', another PC's, and
  ones whose tag cannot be read.
- Every leftover left behind is logged with its size on each pass (`left_behind`). Nothing
  removes one.
- Other temps are removed only under names `stage_bytes` actually stages (`is_staged_name`:
  `{digits}.snap`, `pending.snap`, `pending.of`, `pending.at`, `pending.due`, `clock`). The r11
  test's `.clock.old` temp now stays.

**Should-fix 5, ledger.** `forget_ledger` now runs before anything changes in each of these:
- `preserve_guarded`;
- Windows `relocate_locked`;
- `adopt_legacy`, when a raw history exists;
- the targeted sweep, before a leftover becomes a snapshot.

**Should-fix 6, legacy listing.**
- Windows `scan_locked` first adopts every raw history it finds (`legacy_notes`, deepest
  first, best effort).
- It then publishes only encoded rows, and only snapshots named exactly `{id}.snap`.
- `read`'s adoption is best effort, so a busy unrelated raw file no longer makes a listed
  encoded snapshot unreadable.

**Should-fix 7, documentation.** `WINDOWS.md`'s File recovery section now:
- states exactly what a record proves;
- says when an existing copy may stand in for a recovered body;
- says recovered snapshots are subject to the size budget;
- says which leftovers stay, and that they are logged;
- says a busy or unreadable `pending.of` still fails that pass, unlike a busy snapshot;
- covers the change-time check and how legacy listing works.

**Should-fix 8, oversized pending bodies.** Promotion checks the held body's size before reading
it. One larger than the policy's or the hard cap waits, never cleared, and never stops the
listing. Recording stops with an error rather than replace or clear such a body.

**Nit.** `bound_times`' doc names its evidence: the record was written for this file identity
with this length and seal, and its times are the ones written with it.

### Linux unchanged

- Every production change is behind `#[cfg(windows)]` with one exception: `fsutil::DirRecord`
  gains a `change` field that `dir_records` parses. It is plain byte parsing that Linux compiles,
  but nothing on Linux reads the field (`allow(dead_code)` there).
- The vault test fixtures changed are Windows only.

Linux `cargo test` runs the same 363 tests as r11, all passing.

### Gaps

- None of the Windows tests have run on Windows; they compile for both Windows targets.
- File identities on FAT volumes come from the entry's position (`file_key`'s 64-bit fallback), so
  there a new file in the same slot could carry the same identity.
- The seal is FNV-1a: a deliberate in-place rewrite to other bytes of the same length and seal
  passes.
- Change times are compared between the listing and the hold. If a file system's directory
  listing reported a stale change time for a closed file, that file would be left (never
  removed) until a listing agrees.
- Leftovers of another live process here (including a reused PID) stay and are logged on every
  pass. There is still no global bound on leftovers, and no command to recover or discard them.
- A busy or unreadable `pending.of` stops that maintenance pass.
- An oversized pending body blocks recording for that note until it is moved or removed by hand.
- Raw (pre-r9) histories with a part starting with `~~` or `~.` still list under the decoded
  name.

## Review r13 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r13.md` (static, of 7a70a309). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 356 passed, 0 failed, 7 ignored; the same 363 test names as r12; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

As asked, there is one provenance rule, with one per-call rule for removals.

1. **A pending record matches only an unchanged file.** `pending.of` is now
   `"{at} {due} {len} {seal} {file identity} {version mark}"`.
   - The version mark is the file's `ChangeTime` (new `win::version_mark`). It is trusted only
     on NTFS and ReFS, and only when it is above zero. Any other file system, an unnamed one,
     or a placeholder gives `Unsupported`.
   - `bound_times` needs all four to match. `bind_pending` reads the identity and the mark
     through a handle that has not written the file.
   - The new `bind_published` closes the handle that published a body, so its close can no
     longer move the mark. It then holds the file again, checks the identity and bytes, and
     binds through that hold.
   - Where marks are unsupported, `bind_pending` writes no record (it removes any), so every
     pending body there is unproven.
2. **One removal decision per entry per maintenance call.** A `Pass` guard in `scan_locked`
   keeps a set (`DECLINED`, keyed by folder identity and name) of entries a removal left because
   they changed since they were listed or counted. That covers expiry's mark or identity
   mismatch, an unproven expired pending body, and pruning's stamp mismatch. No later step in the
   same call removes them; the next call judges them afresh.

**Blocker 1, same-file replay.**
- A→B→A in place moves the change time, so the old record no longer matches. Expiry leaves the
  body, promotion keeps it as a snapshot dated the pass, and a recording keeps a copy before
  superseding it.
- A reused file id would also need the old change time.
- Recording removes the old record before it reuses the slot, so nothing names a body there
  between publish and bind.
- A merge that moves a body binds again from the held file after the move.
- Drives with no usable change times have no proven pending bodies.

Test (Windows only, compiled, not run):
`a_body_rewritten_in_place_back_to_its_recorded_bytes_is_unproven_on_windows`. It covers the same
file rewritten A→B→A, checked to keep its identity, with a 50 ms pause so the clock moves. It
asserts a snapshot dated the pass, through both maintenance and a superseding recording.

**Blocker 2, reconsidered in the same call.**
- Expiry declines a numbered snapshot whose mark no longer matches the listing, or whose identity
  changed (`hold_file_at` → `Other`).
- The second expiry pass, which pruning runs, skips declined names, and so does `remove_charge`.

The r12 fixture is split into two tests:
- `a_same_size_rewrite_with_its_old_time_is_never_removed_on_windows`: pruning only, now through
  `rewrite_in_place`.
- New `a_snapshot_left_as_changed_stays_for_the_whole_maintenance_on_windows`: the target is the
  only expired file in its history, so the one-shot `expiry-snap-listed` step is its own (the test
  asserts the step fired). A `max_entries: 1` budget would otherwise pick it first. The target
  survives the whole call. A control in a separate history shows an untouched expired snapshot
  is still removed.

**Should-fix 1, unusable change times.**
- Zero, a negative value, or a drive other than NTFS/ReFS gives no mark. Then `stamp_of` is
  `None`, expiry's comparison fails, and nothing there is removed automatically.
- A stable mismatch between the listing's change time and the handle's leaves that file
  unremoved forever. `WINDOWS.md` says so, and that the history can then stay over budget.

**Should-fix 2, repeated recovery copies.** An unproven body kept as a snapshot is then bound to
that time with due `RECOVERED` (0) (`keep_found`).
- A retry finds the same body proven as of when it was first found, and `keep_copy` reuses that
  copy, since it is no older.
- Promotion orders it: copy, bind, clock, clear.
- A merge's displaced destination is bound the same way. Its record stays until the replacement
  is in, because it names the old file and its mark and so cannot match the new body.
- Recording and merge (`keep_superseded`) also give a proven recovered body its copy again when
  it has none.

Tests (Windows only, compiled, not run):
- `a_different_body_merge_stopped_part_way_keeps_one_copy_on_windows`: a different-body merge
  faulted after the destination is written (`history-dispose`), and during source record cleanup
  (new `history-records` step). Each is retried with a maintenance pass in between. Each ends
  with one copy of the displaced body, the source gone, and the source's body at the new name.
- `a_promotion_stopped_part_way_keeps_one_copy_on_windows`: an unproven promotion faulted before
  the clock (new `promote-clock` step), then run again, leaves one snapshot dated the first time
  it was found.

**Should-fix 3, sidecars stopping the walk.**
- `pending_record` treats a record that cannot be read as none (logged), so the body is
  unproven and kept.
- A note or folder whose promotion or expiry fails is logged and left, and the rest of the walk
  and the pruning go on (`promote_all`, the new `expire_pending`, and `expire_tree`'s folders).

**Should-fix 4, leftovers and noncanonical names.**
- `account_tree` charges each `.pending.snap.old*` leftover as `ChargeKind::Leftover`: counted
  toward the budget, never removed by it.
- Listing renames a snapshot under a noncanonical name to `{id}.snap` (new `canonical_names`,
  through a hold on the listed file), or to the next free number above it. So `01000.snap` lists
  and reads. One that cannot be renamed is logged.
- New test `a_snapshot_under_another_name_for_its_number_lists_and_reads_on_windows`.
- Reporting unresolved storage in the UI would need a frontend change, which this backend-only
  round does not make. See Gaps.

**Should-fix 5, stale ledger after a partial clear.** Recording's clears go through the new
`clear_counted`, which adjusts the known total as soon as the body is disposed, before the
records are removed.

**Should-fix 6, oversized pending bodies.**
- Merge checks both bodies' sizes before reading. A body over the hard cap leaves the source with
  the old folder, instead of stopping the merge.
- Retention and the budget still remove a proven body over a custom cap, like any proven capture.
  `WINDOWS.md` and the code comment now say so instead of "never cleared".

**Should-fix 7, documentation.** `WINDOWS.md` now:
- says exactly what a record match shows: identity, change time, length and checksum;
- says that two writes in one clock tick can share a change time;
- says that FAT, exFAT and similar drives have no proven pending bodies and no automatic
  removal;
- separates one expiry check from the whole maintenance call;
- covers budget effects on recovered snapshots and leftovers;
- spells out the oversized-body behavior;
- says how noncanonical names are renamed, and that an unrenamable one stays unlisted.

**Nit.** `bound_times`' comment now says a match shows that the record was written for this file
and nothing has written to it since, as far as change times tell, and no more.

### Linux unchanged

- Every change is behind `#[cfg(windows)]`, including the new `ChargeKind::Leftover` variant, so
  the Linux pruning match is untouched.
- `win.rs` is Windows only.

Linux `cargo test` runs the same 363 tests as r12, all passing.

### Gaps

- None of the Windows tests have run on Windows; they compile for both Windows targets. The new
  ones rely on NTFS for the temp folder, and on a 50 ms pause for the change time to move.
- A change time is not a generation counter. Two writes in one clock tick (as little as ~1 ms,
  up to ~16 ms) can share one, so a rewrite back to the same bytes right after a capture could
  still match.
- On FAT, exFAT and other drives without trusted change times, File recovery removes nothing
  automatically, so the history grows without bound there. A retry after a failed bind there can
  also keep one more copy.
- Unresolved leftovers count toward the budget and are logged, but the UI does not report them,
  and File recovery cannot restore them. Getting one back means taking the file from the history
  folder by hand.
- A binding is best effort. If writing `pending.of` fails after a recovery copy, a retry keeps one
  more copy, never fewer.
- A file whose listing and handle report different change times is never removed automatically.

## Review r14 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r14.md` (static, of fe90715a). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 356 passed, 0 failed, 7 ignored; the same 363 test names as r13; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

As the brief preferred, this round takes a simpler rule rather than adding checks to the record.
**On Windows a pending body carries its own capture times.** There is no record beside it, and
nothing to bind.

The new format (`body_bytes`) is a header followed by the text:
`"\0grove-pending 1 {at} {due} {len} {seal}\n"`.
- `parse_body` accepts the times only when the header is whole and the text after it has that
  length and checksum.
- Anything else (text without a header, an earlier build's body, a damaged header) is unproven,
  and its text is all of its bytes.

This removes everything r11–r13 built to tie a separate record to its body:
- `pending.of`, `record_line`, `bind_pending`, `bind_published`, `pending_record` and
  `bound_times`, plus the identity and version-mark comparison for pending bodies;
- `win::Key::text` and `Key::parse`.

The decision rests on the body's own bytes: whatever holds exactly these bytes holds this
capture's text and times.

**Blocker 1, shared tick and publication gap.**
- **Shared tick:** no time is compared any more. A→B→A with the bare text loses the header and
  is unproven. A rewrite back to the exact original bytes, header included, is that capture's
  bytes again, so expiring it removes nothing newer than its header says.
- **Publication gap:** gone. The header and text go in together as one staged file, so there is
  no separate bind step for another program to race.
- **Earlier builds:** their bodies and records are unproven once, and kept as found. Records
  from earlier builds are no longer read; one that can't be removed is logged and left
  (`remove_records`, now best effort).

Tests (Windows only, compiled, not run):
- `a_body_rewritten_in_place_back_to_its_text_is_unproven_on_windows`: the same file is rewritten
  A→B→A with no pause, so within one clock tick, through both maintenance and a superseding
  recording, and is kept as a snapshot dated the pass.
- `a_pending_body_is_judged_by_its_own_bytes_on_windows` replaces the r12 replay test. The bare
  text in a new file, and an earlier capture's text over a later body, are kept. The earlier
  capture's whole file put back expires as that capture.

**Blocker 2, a declined file renamed within the call.**
- `DECLINED` now holds both the slot (folder identity and name) and the file's own identity
  (`Declined { slots, files }`).
- Anything that stops a removal now declines the entry: a change, or the file gone, busy or not
  a file. That covers expiry of snapshots and pending bodies, and pruning (`remove_charge`).
- `declined(folder, name, file)` matches either set, so a file moved to another number, before
  or after expiry held it, gets no new decision in the same call.

Test (Windows only, compiled, not run):
`a_declined_snapshot_moved_to_another_number_stays_for_the_call_on_windows`. It has two cases:
- rewritten when listed, then moved to another expired number once expiry let go (new
  `expiry-passed` step);
- moved away before expiry could hold it.

In both, a one-entry budget would otherwise pick the file first, and it survives the call.

**Should-fix 1, recovery copies per retry.**
- `keep_found` copies the unproven text (`keep_copy`). It then rewrites the body, only as the
  held body, with a header marking it kept (`due` `RECOVERED`) and naming that copy's number.
- A retry calls `ensure_copy`, which holds that very snapshot and checks it still holds the
  text, whatever newer snapshots exist. It makes a new copy only if that one is gone or changed.
- Merges mark both sides this way (`prove_found`) before deciding.

Tests (Windows only, compiled, not run):
- The promotion retry test now adds a different, newer snapshot between attempts, and still ends
  with the one copy.
- The different-body merge test gains a fault before the destination is replaced (new
  `merge-replace` step), so the original destination body stays in place. That case runs before
  the existing `history-dispose` and `history-records` cases, each retried with a maintenance
  pass in between, and each ending with one copy of the displaced body.

**Should-fix 2, orphan records stopping the scan.** On Windows, `drop_obsolete_meta` logs and
leaves an entry or folder it cannot clean, and goes on. The Linux branch is unchanged. Records
are no longer read anywhere, so a busy one blocks nothing.

**Should-fix 3, an aside left by a failed disposal.** `replace_held` now returns whether the old
body stayed at its temporary name. When it did, recording lets the known total go instead of
adjusting it.

**Should-fix 4, an extra walk while rows load.**
- The separate `canonical_names` walk is gone. The listing walk (`collect_marked`) renames a
  noncanonical snapshot (`canonical_name`) when it meets one and lists it under its new number.
- Accounting and expiry read a pending body's age from its header through a fully shared open
  (`win::peek_listed`, at most about 150 bytes) instead of a separate record file.
- The per-file volume query (`version_mark`) now runs only where a numbered snapshot is about to
  be removed.

Native latency is not measured. That needs Windows, and this round has none (see Gaps).

**Nit.**
- The comments on `seal`, `version_mark` and the expiry comparison now state the actual check
  and its limit: a change time catches a rewrite in a later tick, not one within the same tick.
- The `WINDOWS.md` pending, recording, promotion and expiry, merge and pruning text is rewritten
  for the header. It drops "any rewrite moves the change time", and says a declined file is
  tracked across renames.

### Linux unchanged

- Every production change is Windows-only: the header, the merge, promotion, expiry, accounting,
  `win.rs`, and the `cfg(windows)` branch in `drop_obsolete_meta`, whose Linux branch is
  unchanged.
- Shared tests read pending bodies through `read_pending`, which is `fs::read_to_string` on
  Linux.

Linux `cargo test` runs the same 363 tests as r13, all passing.

### Gaps

- None of the Windows tests have run on Windows; they compile for both Windows targets. Native
  latency of listing with File recovery open is unmeasured.
- The header's checksum is FNV-1a, not cryptographic. A file built to carry a matching header for
  other text passes. Copying an expired capture's whole file back into the slot expires it as
  that capture (by design: its bytes are that capture's).
- Numbered snapshot removal still compares change times. A rewrite within the same clock tick as
  the listing can pass that check. Drives without trusted change times still never remove
  snapshots automatically.
- If marking a body as kept fails (the replacement fails), a retry keeps one more copy, never
  fewer.
- The first maintenance after this build keeps each pending body an earlier Windows build left
  as one snapshot dated that pass.
- Unresolved leftovers are counted and logged, but not shown in the UI, which would need a
  frontend change this backend-only round does not make.

## Review r15 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r15.md` (static, of 7a6949ad). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 357 passed, 0 failed, 7 ignored; r14's 363 test names plus the one new Linux test (364); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed since 07e9249 |

Following the brief ("prefer simpler rules over more record machinery"), this round removes a
mechanism rather than patching it. **Two rules replace r14's recovery marker:**
- **A name for framed bodies.** Windows writes its framed pending body to `pending.frame`
  (`PENDING`). `pending.snap` on Windows is always an earlier build's raw text, never parsed as a
  header.
- **Unproven means moved whole.** A body no header proves (raw, damaged, or an earlier build's) is
  moved through its hold to a numbered snapshot as of when it is found (`keep_whole`). It is never
  copied, and never rewritten with a marker. A retry therefore finds nothing left to move.

This removes `RECOVERED`, `keep_found`, `keep_copy`, `ensure_copy`, `keep_superseded`,
`prove_found` and `newest_held`'s use as a copy finder. One helper takes their place,
`copy_since(dir, content, at)`: the copy of a *proven* capture's text, under that capture, unless a
snapshot numbered `at` or later already holds exactly that text (checked through a hold).

**Blocker 1, framed asides published with their header.**
- `keep_old_body` now handles a framed aside (`.pending.frame.old…`). It holds the aside and
  parses it.
- A valid frame gives its text only to `copy_since` under its capture. The aside is disposed only
  after that succeeds. If disposal fails, the aside is logged and left, and the next pass finds
  the copy instead of making another.
- **Damaged-frame policy:** a frame whose header does not check out is moved whole, as found, to a
  snapshot as of the pass. Some of its bytes may be note text, so nothing is dropped, and a
  preview or restore shows the header line. On Windows `read` allows `DEFAULT_MAX_NOTE_BYTES +
  HEADER_MAX` for such a file, so the header cannot make it unreadable.
- A raw `.pending.snap.old…` aside (earlier builds) is still moved whole, as before.

Test (Windows only, compiled, not run): `a_framed_aside_gives_only_its_text_to_a_snapshot_on_windows`.
It plants a valid framed aside and a damaged one, then runs two passes. It checks:
- the actual `read()` of the snapshot under the capture returns the text, with no header;
- there is exactly one such snapshot after the second pass;
- the damaged one is kept whole;
- both asides are gone.

**Blocker 2, Windows frames reaching Linux.** Windows bodies now live in `pending.frame`, which no
Linux build reads as text. Linux takes one in at the pending boundary (`import_frame`):
- during expiry, in the folder that has one;
- during a merge, from the source into the destination (`merge_file`, before anything else).

Linux reuses the frame parser (`header_of`, `parse_body`, `seal`, `Found`, `Times`, `BODY_MAGIC`,
`HEADER_MAX` are no longer Windows-only).
- A proven frame becomes a snapshot of its text under its capture.
- An unproven one is kept whole as of now, as Windows would keep it.
- Then the file is removed.

Native Linux histories never contain `pending.frame`, so Linux recording, merging, promotion and
expiry of `pending.snap` are unchanged. Snapshot text is never rewritten. The only extra work for a
native Linux history is one `classify` per folder in expiry.

Test (Linux, run): `a_windows_pending_body_is_taken_in_as_its_text_on_linux`. Two histories each
carry a Windows frame. A merge of one into the other, then maintenance, leave:
- each frame's text readable under its capture;
- no `pending.frame` left behind;
- no file in the merged history starting with the frame's magic;
- the source history removed.

**Blocker 3, legacy text that looks like a frame.** The discriminator is the file name. Windows
never parses `pending.snap`. The sweep (`sweep_found`) moves an earlier build's `pending.snap`
whole to a numbered snapshot, and the budget counts one it could not move as a `Leftover` (never
removed). A merge first sweeps the destination (`merge_moving`), so only framed bodies meet there.

Test (Windows only, compiled, not run):
`a_raw_pending_body_that_looks_framed_is_kept_whole_on_windows`. A raw `pending.snap` whose text is
a complete, valid frame of an expired capture survives maintenance. It is kept whole as of the
pass, and `read` returns exactly its bytes.

**Blocker 4, a second decision after a failed removal.**
- **Snapshot expiry:** the result of hold, mark check and dispose is gathered first. Every
  outcome that is not a removal declines the entry, an unexpected hold error or a failed dispose
  included, and the error is only then returned.
- **Pending expiry** (`expire_pending`): the same pattern.
- **`remove_charge`:** a failed dispose, a failed `clear_pending_held`, and a hold error outside
  the filtered set now decline before the error goes up.
- **Promotion:** the expired branch of `promote_one` checks `declined(folder, PENDING, key)`
  before removing, and declines on failure. Its other branch publishes a copy and never removes
  without one.

Test (Windows only, compiled, not run):
`a_snapshot_whose_removal_failed_stays_for_the_call_on_windows`. An expired snapshot is read-only,
so its disposal fails. After the first expiry it is made writable and moved to another expired
number. The second expiry and a one-entry budget both leave it.

**Should-fix 1, two copies on a merge's first attempt.** `prove_found` and `ensure_copy` are gone.
The different-text branch makes or finds one copy through `copy_since` and holds it in `guards`
once. There is no header copy number left to update.

**Should-fix 2, one marker for two meanings.** The marker is gone, so a body's header now carries
only its capture times. Recovery-copy identity is the snapshot's content from the capture on,
checked through a hold (`copy_since`), not a number in the header. Retention rule: a proven
capture expires by its own header. Its earlier copy, if any, is an ordinary snapshot with its own
number and age.

Tests (Windows only, compiled, not run):
- `a_merge_retry_finds_or_remakes_the_displaced_copy_on_windows`: a merge stopped after the
  displaced copy (`merge-replace`), with the copy renumbered or removed before the retry, ends
  with exactly one copy.
- The existing different-body merge retry test now uses a proven destination body, so it runs the
  copy branch. It checks the copy is under the capture (`now - 799`) for all three fault points.
- The promotion retry test uses a proven body and a newer, different snapshot in between. It
  checks one copy under the capture.

**Should-fix 3, pending removal on unsupported volumes.** `expire_pending` and `promote_one`'s
expired branch remove a pending body only when `win::version_mark` works on it (NTFS, ReFS). On
FAT32, exFAT and shares without change times an expired pending body waits, as snapshots already
did. Budget pruning already required a version mark (`stamp_of`). WINDOWS.md states it.

**Should-fix 4, recording size.** `record_locked` checks the decoded text of a proven body against
`policy.max_note_bytes`, as well as the file against `body_cap`, before keeping or replacing it.
Promotion's existing text check is unchanged.

**Nit.** The comments on `record_locked`, the pruning loop, `remove_charge` and the Windows
`expire_tree` now speak of headers, not records. The merge's comment on earlier-build records was
updated too.

### Linux unchanged

- Native Linux histories behave as before: recording, merging, promotion and expiry of
  `pending.snap` and numbered snapshots are untouched. Every earlier Linux test passes under its
  old name.
- The one addition is the import of a Windows `pending.frame` (Blocker 2). It is reached only
  when such a file is present, and costs one `classify` per folder in expiry. It has one new
  Linux test.
- The frame parser is now compiled on Linux too (shared, unchanged).

### Gaps

- The Windows tests are compiled, not run: there is no Windows machine here.
- r14's own format (a frame inside `pending.snap`) never shipped. A history r14 wrote would have
  its framed `pending.snap` kept whole as of the pass, header included, by the Blocker 3 rule.
- `copy_since` matches by content. A snapshot from the capture on that holds the same text for
  another reason stands in for the copy. That keeps the text, but not under the capture's own
  number.
- `keep_whole` gives up after 1000 taken numbers in a row and returns an error, as
  `keep_old_body` did.

## Review r16 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r16.md` (static, of 6ff112a3). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 360 passed, 0 failed, 7 ignored; r15's 364 test names plus the three new Linux tests (367); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (damaged files never reach the frontend) |

One new rule carries most of this round. **A file kept whole that holds no usable note text is a
damaged file (`{number}.damaged`, `DAMAGED`), never a snapshot.** That covers:
- a framed body or framed aside whose header does not prove it;
- anything too large to read;
- anything that is not text.

A damaged file is never listed, read, previewed or restored. Nothing removes it automatically,
Windows counts it toward the budget, and it is retrieved byte for byte from the note's history
folder, as leftovers already were. Raw bodies from earlier builds are plain note text. They are
still kept as snapshots when they are text within the limit.

**Blocker 1, damaged frames in Restore; the read allowance.**
- Windows: `keep_whole(dir, body, from, ext)` moves through the hold to `{id}{ext}`. Every framed
  slot that is unproven (recording, both sides of a merge, promotion) uses `DAMAGED`. So does a
  framed aside that is unproven or unreadable (`keep_old_body`).
- A raw aside or raw `pending.snap` goes through `whole_ext`: `.snap` when it is valid UTF-8
  within `DEFAULT_MAX_NOTE_BYTES`, otherwise `DAMAGED`.
- Recording no longer stops on an unproven framed body over the note limit. It is moved to a
  damaged file. A proven one over the limit still stops the recording, as before.
- **The read allowance is gone, deliberately, rather than extended to `read_file_opt`.** Every
  numbered snapshot is now note text within the limit, so nothing needs the allowance. Ordinary
  Restore can only receive a usable payload. An oversized numbered file can no longer come out of
  this path to block `newest_held` or a colliding merge.
- No page change: the frontend never sees a damaged file, so the frontend checks were not rerun.

Tests (Windows only, compiled, not run):
- `a_framed_aside_gives_only_its_text_to_a_snapshot_on_windows` now checks the damaged aside. It
  is a damaged file holding exactly its bytes, `read` of its number fails, no snapshot holds it,
  and the history rows (`texts`) don't show it.
- Seven earlier tests that put raw text in the framed slot now expect a damaged file instead of
  a snapshot:
  - `a_pending_body_is_judged_by_its_own_bytes_on_windows`
  - `a_body_rewritten_in_place_back_to_its_text_is_unproven_on_windows`
  - `a_pending_merge_never_ages_an_unproven_body_on_windows`
  - `an_unproven_body_is_never_folded_into_an_expired_snapshot_on_windows`
  - `a_pending_body_put_in_place_of_an_expired_one_is_kept_on_windows`
  - `a_pending_body_merges_with_its_own_times_on_windows`
  - `a_pending_merge_keeps_the_destination_capture_it_cannot_improve_on_windows`
- `a_duplicate_recording_keeps_a_pending_body_it_did_not_record_on_windows` now expects the
  displaced body as a damaged file. The save then duplicates the newest snapshot and clears the
  slot. Its second half checks that a body it recorded itself is superseded and not kept.

**Blocker 2, a Linux match that expires in the same pass; claiming before reading.** The Linux
importer is now `import_entry`, called from expiry (`import_windows`, per folder) and from
`merge_file`. In order:
- It **claims** the file first, renaming it (`rename_noreplace`, never over a file) to a
  set-aside name of this process: `.pending.frame.old-{n}.{pid}.{tag}.tmp`. A file synced into
  the old name meanwhile stays for a later pass. A claim the import stops on is itself an aside,
  so the next pass takes it in again.
- It reads **raw capped bytes** from the claim (see SF1).
- A proven capture counts as already kept only if a snapshot **numbered at or after the
  capture** holds exactly its text (`holds_since`). The review's 1000/2000 case therefore
  publishes 2000, and the same pass expires only 1000.
- It **publishes without clobbering**: `publish_snap` stages the file and renames it in with
  `rename_noreplace`, stepping to the next number on EEXIST. Only then is the claim removed.

`Dir::rename_noreplace_to` (the same renameat2/linkat code, across two folders) is the only new
primitive.

Test (Linux, run): `a_windows_capture_is_never_matched_to_an_expiring_snapshot_on_linux`. It sets
up `1000.snap` X and a frame for X captured at 2000, with the cutoff at 1500. After maintenance,
1000 is gone, the frame is gone, and `read(2000)` is X.

**Blocker 3, Linux deleting copied crash asides.** `old_body_owner` and `is_old_body` are shared
now, and `windows_entry` names the Windows-only files: `pending.frame`, frame and snap asides,
and damaged files.
- **Save sweep:** Linux `sweep_tmps` (save, preserve) skips them.
- **Merge:** `merge_file` sends them to `import_entry` before anything else. Asides are taken in,
  and damaged files move with the history (`move_free`, never over a file), so clearing the
  source loses nothing.
- **Expiry:** takes in asides as well as the slot.

Test (Linux, run): `windows_asides_survive_a_save_and_a_merge_on_linux`. It has two parts.
- A save sweeps temporary files and then runs maintenance. A framed aside and a raw aside are
  kept through the sweep and taken in by that maintenance. The framed one reads back as its text
  under its capture, and the raw one becomes a snapshot. Before this round the sweep deleted
  both.
- Fresh asides are then merged straight into an existing history. Both arrive the same way, the
  earlier imports move with the history, and the old folder is gone. No file starts with the
  frame's magic.

**Should-fix 1, Linux size and bytes.**
- The importer reads raw bytes capped at `DEFAULT_MAX_NOTE_BYTES + HEADER_MAX`, with no lossy
  decoding, and applies the payload limit after parsing.
- A full-size Windows capture is taken in.
- A file that is malformed, not UTF-8, or larger than the cap is moved whole to a damaged file.
  Its bytes are never rewritten.
- An import error in expiry is logged and the walk goes on, so unrelated histories are not
  blocked.

Test (Linux, run): `windows_bodies_at_the_limit_or_damaged_are_kept_as_they_are_on_linux`. It
covers three histories:
- a 1 MiB payload, which reads back whole;
- a bad-seal frame carrying non-UTF-8 bytes, kept as a damaged file byte for byte;
- a file over the cap, kept the same way.

Neither damaged case leaves a snapshot behind, and maintenance succeeds.

**Should-fix 2, a held copy hidden from the pending merge.**
- `copy_since(dir, content, at, held)` lists the folder and looks at snapshots numbered from the
  capture on. One this merge already holds (`guards`, matched by file identity) is checked
  through that hold and reused through `try_clone`, so it is never held a second time.
- Only a snapshot of the same size is read, which keeps the scan cheap for history rows.

Test (Windows only, compiled, not run): `a_merge_reuses_a_copy_it_already_holds_on_windows`. Both
folders have `{now-500}.snap` holding the destination's pending text, and the source's pending
text differs. After the merge there is exactly one snapshot of that text, at `now - 500`.

**Should-fix 3, a nested merge stranding a raw body.** `merge_moving` now sweeps the source
folder as well as the destination. Every merged folder, nested ones included, comes through
there under its hold. An earlier build's `pending.snap` becomes a snapshot that then moves with
the rest. Damaged files in a merged folder also move (`keep_whole` into the destination).

Test (Windows only, compiled, not run): `a_nested_merge_keeps_an_earlier_raw_pending_body_on_windows`.
`F` is renamed onto `G`, and both have `n.md` histories. `F/n.md` has a raw `pending.snap`. It
ends as one snapshot in `G/n.md`, and `F` is gone.

**Nit.** The magic's comment now says that only a framed name is ever parsed, and that note text
may start with those bytes. The promotion and aside comments name `pending.frame` and its asides.

### Linux unchanged

- Native Linux histories behave as before. Recording, merging, promotion and expiry of
  `pending.snap` and numbered snapshots are untouched.
- Every earlier Linux test passes under its old name; three Linux tests are new. `snapshots_holding` and `damaged_holding`
  are now shared test helpers.
- What is new on Linux applies only to files a Windows build writes. The save sweep keeps them,
  expiry and merge take them in, and `Dir::rename_noreplace` now delegates to
  `rename_noreplace_to`.

### Gaps

- The Windows tests are compiled, not run.
- No UI shows damaged files. Getting one back is by hand, from the history folder, as with
  leftovers. A page action would be a frontend change this round does not make.
- Linux does not count damaged files or Windows asides toward its budget. They only arrive in
  histories copied from Windows, and they are never removed.
- On Linux, a raw (earlier-build) aside whose import stops after publishing and before removing
  its claim is published again on the next pass, under a new number. That keeps more, never
  less. A framed one finds its copy by `holds_since` and is not published twice.

## Review r17 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r17.md` (static, of f550893e). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 364 passed, 0 failed, 7 ignored; r16's 367 test names plus the four new tests that build on Linux (371; the two new Windows tests compile in both Windows checks); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

Three simple rules carry this round:
- **One test before publishing** (`usable`). A header that proves the body, and UTF-8 text within
  `DEFAULT_MAX_NOTE_BYTES`. It is applied everywhere a framed body is found: the Windows slot in
  recording, merge and promotion; Windows framed asides; and Linux import.
- **A failed read is never damage** (`read_frame`, `whole_ext`). Only a file larger than any body
  File recovery writes, or whose bytes fail the test, is moved whole to a damaged file. A read
  error leaves the file for the next pass.
- **Files kept apart stay out of the budget.** That covers damaged files, asides and unmoved raw
  bodies (`ChargeKind::Leftover`, now on Linux too). They are never removed and never push
  snapshots out. Their count and bytes are logged with the history folder on every maintenance
  (`report_apart`), and each damaged file is logged as it is made (`damaged_logged`).

**Blocker 1, a raw aside matched to an expiring snapshot (Linux).** A raw aside has no capture
time, so `import_entry` now moves its own file (the claim) to a fresh snapshot numbered from now
(`move_free(…, ".snap")`). There is no match against existing snapshots and no copy. It lasts the
whole retention from when it was found, and a retry finds nothing left to publish. That also
fixes should-fix 4 for raw asides.

Test (Linux, run): `a_raw_aside_is_never_matched_to_an_expiring_snapshot_on_linux`. It sets up
`1000.snap` holding X and a raw aside holding X, with the cutoff at 1500. Afterwards 1000 is gone
and exactly one snapshot of X is numbered from the pass.

**Blocker 2, a Linux merge deleting late arrivals.**
- `merge_dirs` no longer ends in `clear_contents`. Each file the listing saw is merged, then
  removed only while it is still the file listed (`file_ino`: device and inode).
- Windows files are removed by `import_entry` itself, which removes only what it claimed and
  took in.
- A merged subfolder and the source folder are removed only when empty (`remove_if_empty`), so
  anything that arrived after the listing stays with them.
- An import error inside a merge is logged and the merge goes on.
- The link fallback of `rename_noreplace_to` unlinks `from` only while it is still the file just
  linked.

Test (Linux, run): `a_merge_leaves_what_arrived_after_its_listing_on_linux`. Through two new test
steps (`merge-listed`, `import-claimed`), three files arrive mid-merge: a different capture at
the name just claimed, a snapshot, and an aside. The claimed capture reaches the destination and
all three late files stay in the old folder. The old folder's next maintenance takes the Windows
ones in there.

**Blocker 3, a transient read failure taken for damage.**
- Linux: after the claim, a failed open or read returns an error. The claim stays as an aside, is
  logged, and is taken in on the next pass.
- Windows: `keep_old_body` leaves a framed or raw aside whose read fails (`read_frame`, and
  `whole_ext`, which now returns `Result`).

A test step (`frame-read`) injects one read failure.

Tests:
- Linux, run: `a_failed_read_of_a_windows_body_is_retried_not_damaged_on_linux`. The body is
  taken in on the next walk, and no damaged file or claim is left.
- Windows only, compiled, not run: `a_failed_read_of_an_aside_is_retried_not_damaged_on_windows`.

**Should-fix 1, one usability check on Windows.**
- Recording, both sides of a merge, promotion, and framed asides all go through `read_frame` and
  `usable`.
- An active body too large to read is moved whole to a damaged file in each place, instead of
  stopping the recording, staying behind in a merge, blocking the other side, or waiting in
  promotion.
- A frame whose checksum is valid but whose text is not UTF-8, or is over the cap, is damaged and
  never published.
- `body_cap` and the recording's "too large to keep" error are gone.
- A usable capture over the vault's own, lower limit still waits in promotion, as before.

Test (Windows only, compiled, not run):
`a_body_that_is_not_usable_is_damaged_wherever_it_is_found_on_windows`. It covers four cases:
- promotion of an oversized slot;
- a recording over an oversized slot, which goes on;
- a merge onto an oversized destination, whose source body moves in;
- a checksum-valid aside over non-UTF-8 bytes.

Each ends as exactly one damaged file, with no snapshot.

**Should-fix 2, header damage and how to get text back.** WINDOWS.md has a new item, *Finding a
note's history by hand*. It gives:
- the settings folder on each platform;
- how the `file-recovery/<vault>-<16 hex>` name is formed;
- how `notes` mirrors the vault, and the `~` prefix;
- what a note's history folder holds;
- how to take the text out of a damaged file: everything after the first newline when it starts
  with the header magic, otherwise the whole file.

The log names each damaged file as it is made, and maintenance logs their total and the history
folder. I added no Restore UI.

**Should-fix 3, unbounded growth.** Files kept apart are counted on both platforms, are left out of
the budget so they cannot evict snapshots, and are reported on every maintenance. WINDOWS.md
explains how to find and remove them.

Test (shared, run on Linux): `files_kept_apart_never_push_snapshots_out_of_the_budget`. A damaged
file larger than the whole budget does not evict the note's snapshot, and it stays.

**Should-fix 4, stable publication on Linux.**
- Raw asides: fixed by the move (Blocker 1).
- Framed imports: the destination folder is synced (`Dir::sync`) before the claim is removed. The
  `holds_since` match is still separate from the claim's removal (see Gaps).

**Should-fix 5, fixtures.**
- `a_pending_merge_never_ages_an_unproven_body_on_windows` now asserts, per case, exactly one
  damaged file of the destination's text. It also asserts no snapshot of it, its absence from the
  history rows, and that the source folder is gone.
- The supersession check in `a_duplicate_recording_keeps_a_pending_body_it_did_not_record_on_windows`
  also asserts that `p2` was not made a damaged file.
- `expiry_leaves_a_pending_body_put_in_after_its_age_was_read_on_windows` still expected a
  snapshot from a raw slot body, which r16 missed. It now expects one damaged file across two
  passes, and no snapshot.

**Nit.** These comments now say that damaged bodies are kept as damaged files, not snapshots:
- the `merge_pending` doc;
- the account comment for headerless bodies;
- the Windows `sweep_tmps` and `sweep_found` docs;
- the recording and promotion comments;
- five fixture comments.

### Linux unchanged

- Native Linux histories record, promote and expire exactly as before.
- **Merging changed for every Linux history.** The source is no longer cleared wholesale: listed
  files are removed only while unchanged, symlinks and other non-files as before, and the folder
  only once empty. For a quiet history the result is the same as before. Every earlier merge test
  passes.
- Windows-only files are now counted (kept apart), logged, and never removed.
- Every earlier Linux test passes under its old name; four Linux tests are new.

### Gaps

- The Windows tests are compiled, not run.
- On Linux, nothing can hold a file the way Windows does. A framed import checks its copy by name
  and then removes its claim, so another process that rewrites that copy in between is not seen.
  The same holds for the inode check before removing a merged file.
- Files kept apart grow only with damage or interrupted imports. They are logged, but nothing
  limits them, and removing them is by hand.
- No UI shows damaged files.

## Review r18 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r18.md` (static, of 4695f012). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 368 passed, 0 failed, 7 ignored; r17's 371 test names plus the four new Linux tests (375; the two new Windows tests compile in both Windows checks); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

Three simple rules carry this round:
- **A Linux merge moves, never copies and removes.** Each snapshot moves into the new history,
  to its number or the next free one (`move_free`). The new history's own pending version moves,
  unread, to a snapshot under its capture, and the old one's pending version moves in
  (`merge_pending_body`). Nothing is removed for having been copied, so a rewrite in place or a
  replacement during the merge can no longer lose a version. The only files a merge removes are
  the time records `clock`, `pending.at` and `pending.due`, which hold no note text.
- **Linux removes a name only through `drop_name`.** The file at the name is first renamed in one
  step to a name of the call's own. Only the renamed file is judged against the identity expected
  (device and inode, `ident_at`) and removed. Anything else goes back through a link, which never
  replaces, or stays as `.{name}.kept-…` and is logged. That serves the time records in a merge,
  an import's claim, and the hard-link fallback of `rename_noreplace_to`.
- **One usability test before anything destructive** (`usable`). Expiry and the budget on Windows
  now apply it too. A body that fails is moved whole to a damaged file and never removed. A body
  whose read fails is renamed, unread, to an aside (`set_aside`), which every sweep retries.

**Blocker 1, a Linux merge deleting a replacement or a rewrite.** `merge_file` no longer copies.
- A snapshot moves through `move_free`. It never lands on a taken number, and both folders are
  flushed.
- The pending version moves through `merge_pending_body`. The old folder's times are copied
  first, so a stop in between leaves its version with its times in the old folder.
- The time records are retired through `drop_name`, each only while it is the file listed. The
  pending times go only once the old folder has no pending version.
- Unknown files stay where they are.
- A file that fails to merge is logged and the walk goes on; the first error is returned at the
  end.
- The hard-link fallback now retires `from` through `drop_name`, so there is no check-then-unlink
  gap.
- `file_ino`, which opened the file and dropped the handle, is replaced by `ident_at`, an `O_PATH`
  open of any kind of entry that is never followed.

Test (Linux, run): `a_merge_never_removes_a_snapshot_rewritten_or_put_back_while_it_moves_on_linux`.
A colliding `1000.snap` is opened for writing at the listing. Right after it moves, the test
rewrites it in place through that handle and puts a new file at its old name. The new history
keeps its own `1000.snap`, the moved file holds the rewrite, and the file put back stays in the
old folder.

**Blocker 2, a framed Linux import retiring its only good copy.**
- The match is by bytes now (`find_since`, replacing `holds_since` and its lossy reader).
- `publish_snap` returns the file it published, still open.
- After the folder is flushed, the claim goes only while that snapshot is still the file at its
  name and its bytes, read again through the open file, are exactly the capture's text. Even
  then it goes only through `drop_name` against the claim file read, which stays open until then.
- Otherwise the import returns an error, so the claim stays and is logged, and the next pass
  publishes afresh.

Tests (Linux, run):
- `a_windows_capture_is_retired_only_while_its_copy_holds_it_on_linux`: the matching `2000.snap`
  is rewritten between the check and the retirement (test step `import-kept`). The claim is kept,
  and the second expiry of the same maintenance call publishes `x` as `2001.snap`. No claim is
  left and `2000.snap` keeps the rewrite.
- `a_capture_is_never_matched_to_a_snapshot_that_only_reads_alike_on_linux`: a snapshot of
  `a\xff\n` is not taken as the copy of a capture of `a\u{FFFD}\n`.

**Should-fix 1, Windows expiry and budget bypassing the test.**
- `expire_pending` reads the held body with `read_frame`. A usable, expired body is removed as
  before. One that fails the test goes to `keep_whole(…, DAMAGED)`. A read error leaves it.
- `remove_charge` for a pending version does the same. A body that fails the test leaves the
  budget by moving to a damaged file (`Ok(true)`), never by removal.

Test (Windows, compiled): `an_expired_body_that_is_not_usable_is_damaged_not_removed_on_windows`.
Two expired active frames, one with non-UTF-8 text and one 1 byte over 1 MiB, each end as
exactly one damaged file under a tight budget.

**Should-fix 2, raw moves without durable completion, and duplicates on a fallback retry.**
- `move_free` flushes both folders after a move (`flush`, which tolerates EINVAL and ENOTSUP).
  When the number it tries is already this very file, it retires only the source name.
- `import_entry` retires a claim whose file has another link (`nlink > 1`) by name only. That is
  the state a fallback move stopped between link and unlink leaves behind.

Test (Linux, run): `an_interrupted_move_is_finished_not_published_twice_on_linux`. A raw aside is
hard-linked to `{now}.snap`. After maintenance the aside is gone, the text is in exactly that
one snapshot, and no dot-file is left.

**Should-fix 3, active slots that cannot be read.**
- Windows recording sets an unreadable body aside (`set_aside`, `.pending.frame.old-{n}.{pid}.{PC}.tmp`)
  and goes on.
- A Windows merge sets an unreadable source or destination body aside in the destination, and the
  rest of the merge goes on.
- Windows accounting keeps a pending version that no header proves, or that is larger than
  `DEFAULT_MAX_NOTE_BYTES + HEADER_MAX`, apart from the budget (`Leftover`). It can never be
  removed for the budget, so it can no longer push snapshots out in its place.
- On Linux, a merge no longer reads either pending version at all.
- A Linux folder that refuses to flush no longer strands a claim.

Test (Windows, compiled): `a_body_that_cannot_be_read_is_set_aside_and_the_recording_goes_on_on_windows`.
A read failure is injected during a recording. The new body is in place, and the next
maintenance takes the set-aside one in as a snapshot under its capture, with no `.tmp` left.

**Should-fix 4, growth of files kept apart.** `report_apart` now takes the history's size limit.
When the files kept apart exceed it, every pass logs a warning to clear them by hand; their bytes
are still kept. WINDOWS.md gains a *Files kept apart* item. It says they have no limit of their
own (one file per failure, as large as the file it came from), that they are never removed, and
how to manage them.

**Should-fix 5, manual recovery gaps.**
- `damaged_logged` takes the full path. `path_in` gives it: `/proc/self/fd` on Linux, and the new
  `crate::win::final_path` (`GetFinalPathNameByHandleW`, kernel32, no crate) on Windows. A
  set-aside body is logged with its path too.
- WINDOWS.md explains what to do with a damaged prefix: look at the start in a hex editor (a
  header is at most 128 bytes and ends at the first `0A`), and check that no NUL or header
  fragment is left in what is kept.

**Nit.** WINDOWS.md now lists the header's fields and calls the length the field right after the
due time.

### Linux unchanged

- Native Linux recording, promotion, expiry and pruning are untouched, and every earlier Linux
  test passes under its old name.
- A merge on Linux now moves files instead of copying them and clearing the old folder.
  - A colliding snapshot gets the next free number as before.
  - The new history's own pending version always becomes a snapshot, even when the newest
    snapshot or the incoming version holds the same text. That can leave one identical extra
    snapshot.
  - Unknown files and anything that fails stay in the old folder, which is then kept.

### Gaps

- On Windows, the two new tests compile in both checks but were not run.
- A merge of two histories that already share identical snapshots under the same number keeps
  both copies (the second at the next free number), rather than risk removing one.
- An in-place rewrite of a time record (`clock`, `pending.at`, `pending.due`) during a Linux merge
  can lose that time value. It holds no note text.
- `drop_name` stopped between its rename and its unlink leaves `.{name}.kept-…`, which nothing
  removes. It is either another link to a file kept elsewhere or a file kept whole.
- A Linux framed import whose matching snapshot keeps changing keeps its claim (logged) until a
  pass finds the copy stable.
- A Windows active body whose header can be peeked but whose whole read keeps failing stays
  counted in the budget until a read succeeds.
- Files kept apart still have no automatic bound, by design. The warning and the documentation
  are the remedy.

## Review r19 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r19.md` (static, of 24dc3238). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 372 passed, 0 failed, 7 ignored; r18's 375 test names, with the r18 retirement test replaced by `a_windows_capture_is_kept_whole_after_it_is_taken_in_on_linux`, plus the four new Linux tests (379; the new Windows test compiles in both Windows checks); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

The fix brief asks that a file be kept under a recoverable name whenever removing it cannot be
proven safe. That is the one rule of this round:
- **Kept files** (`KEPT = ".kept"`, `{n}.kept`). Linux now removes, after a check, only the time
  records `clock`, `pending.at` and `pending.due`, which hold no note text.
- Everything Linux retired by name in r18 is now moved to a kept file instead:
  - an import's claim;
  - the old name in the hard-link fallback;
  - the second name of a file a stopped move left on both sides;
  - a duplicate of a snapshot in a merge.
- Kept files are:
  - never listed, read, restored or removed automatically;
  - kept apart from the budget and counted with the damaged files (`Leftover`, `report_apart`,
    on both platforms);
  - carried along by merges on both platforms;
  - logged with their path (`kept_logged`);
  - covered by the recovery instructions in WINDOWS.md.
- The checks of r18 that could not be made race-free are gone: the late re-read before
  retirement, the `nlink` shortcut, and `drop_name` for anything but records.

**Blocker 1, a framed Linux import deleting the only capture.** After its text is published,
or found byte for byte in a snapshot from the capture on, and the folder is flushed, the claim is
moved whole to `{capture}.kept` of the history it went into (`move_free(…, KEPT)`). Nothing in
the import unlinks. A snapshot or claim rewritten at any point leaves the original frame
recoverable.

Test (Linux, run): `a_windows_capture_is_kept_whole_after_it_is_taken_in_on_linux` (replaces the
r18 retirement test). The matching snapshot is rewritten right after the import publishes (test
step `import-published`). The frame survives byte for byte as one kept file, and a second
maintenance takes nothing in again.

**Blocker 2, pending times given to another body (Linux merge).** `merge_pending_body` treats a
body and its times as one decision:
- The identities of the destination's times are noted before its body moves out.
- After the move those times are retired with `drop_name` against those identities, so times put
  there meanwhile with another body stay.
- The incoming body goes in only while the slot is free.
- The incoming times are written only when the body now in the slot is the one just moved
  (`ident_at`), never before.
- An unreadable destination time no longer stops the move: the body is numbered now.

Test (Linux, run): `a_pending_merge_never_gives_its_times_to_another_body_on_linux`.
- A fresh body and times arrive, by rename, right after the destination's old body moves out
  (test step `merge-body-out`).
- The merge fails cleanly. The fresh body keeps its own times, the incoming body stays in the old
  folder with its own, and the old destination body is a snapshot under its capture.
- A maintenance pass with the incoming capture past retention publishes the fresh body under its
  own capture.

**Blocker 3, any second link taken as a completed publication.**
- The `nlink > 1` shortcut in `import_entry` is gone; a framed body with a hard-linked backup is
  taken in like any other.
- A raw claim goes to a kept file instead of a snapshot only when its file is one of the
  destination's own snapshots, checked by name and identity.
- In `move_free`, a target that is already this very file sends the source to a kept file of the
  destination. Nothing is removed in either case.
- The fallback of `rename_noreplace_to` links, flushes the destination, renames the old name to a
  kept file (`to_kept`), then flushes the source. It no longer unlinks.

Tests (Linux, run):
- `a_frame_with_another_link_is_still_taken_in_on_linux`: the frame is published under its
  capture, and the backup outside the history is untouched.
- `an_interrupted_move_is_finished_not_published_twice_on_linux` (updated): the leftover name is
  now a kept file, the same file, and the text is in exactly one snapshot.

**Should-fix 1, kept files hidden from recovery.**
- `drop_name` now renames to a kept name (`to_kept`, `{n}.kept`). A replacement it cannot put back
  stays there, logged with its full path; a stop after the rename leaves an ordinary kept file.
- Kept files are counted (Linux and Windows `account_tree`), carried by merges (Linux
  `merge_file`, Windows `merge_moving`), and documented under *Files kept apart* and *Finding a
  note's history by hand*. The documentation says a kept file can hold raw text, a framed body
  (read like a damaged file) or a time record.

Test (shared, run on Linux): `files_kept_apart_never_push_snapshots_out_of_the_budget` now also
holds a 64 KiB kept file.

**Should-fix 2, check-then-unlink of symlinks in a merge.** A symlink or other entry that is not
a file or folder is now left in the old folder, which is then kept. Nothing in a Linux merge
unlinks by name except the time records through `drop_name`.

**Should-fix 3, persistent failures blocking work.**
- Windows recording: a pending body that cannot be held (busy, refused) is left, and the version is
  published as a snapshot at once.
- Windows pruning: a pending version it has to leave is taken out of the total, so it never makes
  pruning remove a snapshot in its place.
- Linux accounting reads the sizes of files kept apart through an `O_PATH` open (`entry_len`), so
  an unreadable one stops nothing.
- A Linux merge logs a subfolder or entry that fails (`merge_child`, `classify`) and goes on with
  its siblings; the first error is returned at the end.
- An unreadable destination time no longer stops the pending move (Blocker 2).

Tests:
- Linux, run: `an_unreadable_file_kept_apart_stops_no_maintenance_on_linux` (a mode-000 damaged
  file).
- Windows, compiled: `a_pending_body_that_cannot_be_held_does_not_stop_a_recording_on_windows`
  (the slot opened with no sharing).

**Should-fix 4, native Linux merges diverging from main.**
- A snapshot that both histories hold byte for byte under the same number is listed once again,
  as on main. Main removed the second copy; it now becomes a kept file outside the list and the
  budget, so it can no longer push distinct text out.
- The destination's own pending version becomes a snapshot only when neither the newest snapshot
  nor the incoming version already holds its text, as on main. Otherwise it is a kept file.
- What still differs from main is stated plainly here and in WINDOWS.md. Main removed those
  duplicates, and copied snapshots before removing the old folder; this branch moves files and
  keeps the duplicates as kept files.

Test (Linux, run): `an_identical_snapshot_is_listed_once_after_a_merge_on_linux`.

**Nit.** WINDOWS.md now says exactly where flushes happen: file moves in both folders; a whole
subfolder moved with a plain rename, not flushed, as on main. It also says the log falls back to
the bare file name when the system gives no folder path.

Two older Linux tests (`a_windows_pending_body_is_taken_in_as_its_text_on_linux`,
`windows_asides_survive_a_save_and_a_merge_on_linux`) asserted that no file in the folder starts
with a frame header. They now check only snapshots for that, and that a kept frame exists, since
the frames are kept by design.

### Linux unchanged

- Native recording, promotion, expiry and pruning are untouched.
- Native merges list the same snapshots as on main, including the identical-duplicate and
  pending cases above. They differ only in what they keep on disk: files main removed are now kept
  files outside the list and the budget, and symlinks stay in the old folder.

### Gaps

- On Windows, the new test compiles in both checks but was not run.
- Kept files accumulate where main removed files; most commonly, every Windows frame taken in on
  Linux leaves one. They are counted, warned about past the history limit, and documented, but
  never removed.
- A Linux merge stopped after the incoming body moves in but before its times are written leaves
  a body with no times. It never expires, and the budget can still remove it as the oldest.
- A time record rewritten in place (same inode) during a merge can still be removed. Records hold
  no note text.
- Windows merge still leaves a source body it cannot hold in the old folder (preserved, not
  merged).

## Review r20 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r20.md` (static, of d7349001). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 376 passed, 0 failed, 7 ignored; r19's 379 test names, with one rewritten under its name, plus the four new Linux tests (383; the new Windows test compiles in both Windows checks); two of main's pending-merge tests check Linux's new outcome under `cfg(not(windows))`; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Blocker 1: a pending merge could give an old capture time to a fresh body (Linux)

`merge_pending_body` no longer puts the incoming body into the destination's pending slot. A
body and its times are separate files on Linux, and no move takes them in together. Any check of
the slot, followed by writes of the times, leaves a window in which another writer's body can get
the wrong times. Leaving a body in the slot with no times has the same problem, through orphaned
records. The incoming body is now published instead. It is moved whole (`move_free`) to a
snapshot of the destination, numbered from its own capture, or from now when that cannot be read.
When the newest snapshot already holds its text, it goes to a kept file instead. The destination's
slot and its times are never written by a merge. The destination's own body is still moved out
to a snapshot first, as on main (to a kept file when the newest snapshot holds its text). Its
times are still retired only by identity. `copy_pending_time` is no longer used by merges.

Difference from main, stated plainly: on main the incoming body stayed pending, so it was
published at its due time, or replaced by the next save within the interval. Here it is listed
at once, as a snapshot under its own capture.

`copy_pending_time` had no other user, so it is removed. Two of main's tests pinned the old outcome
and now check it per platform, unchanged on Windows. On Linux they check that the incoming text is
listed as a snapshot and that the slot is empty:
- `renaming_onto_existing_history_keeps_colliding_snapshots_and_both_pendings`;
- `merging_pending_keeps_the_newer_capture_time`, which on Linux checks the snapshot is numbered by
  the incoming capture and survives maintenance.

Tests (Linux, run):
- `a_pending_merge_never_gives_its_times_to_another_body_on_linux` (rewritten). A fresh body and
  fresh times are put in the destination's slot right after the incoming body moves. They keep
  their own times, the incoming text is a snapshot at its capture, and the fresh body is promoted
  under its own time, not expired.
- `an_incoming_pending_body_is_never_judged_by_orphaned_times_on_linux`. The destination starts
  with orphaned `pending.at`/`pending.due` (a stopped clear) and no body. At the point where a
  merge could stop after the move, the slot is still empty. The incoming text survives an expiry
  pass that the orphaned time would have failed.

### Should-fix 1: the fallback could overwrite a kept file (Linux)

The check-then-rename fallback is gone. `Dir::rename_noreplace_to` (any file, either folder) and
`to_kept` now fail on a filesystem without RENAME_NOREPLACE (EINVAL, ENOSYS, ENOTSUP), with an
`Unsupported` error that says the file stays where it is. Nothing is linked, renamed or removed,
so there are no unflushed directory syncs to ignore either. Import claims use the strict call too,
since a sync program can write `pending.frame`. `Dir::rename_noreplace`, same folder, is back to
main's link-then-unlink fallback. It is documented as only for a name no other program writes, and
its only users are the import's own temp (`publish_snap`) and the settings writer's temps
(`config_io`, unchanged, now back to main's behavior). The renameat2 call goes through one helper
(`noreplace_at`) with a per-thread test switch (`refuse_noreplace_here`).

On such filesystems a Linux merge leaves the colliding files and Windows files in the old folder,
each logged with its path, and a Windows version is not taken in on Linux. WINDOWS.md says so.

Test (Linux, run): `without_noreplace_a_merge_leaves_its_files_where_they_are_on_linux`. With the
switch on, a merge fails and leaves the old snapshot and a Windows frame under their own names,
both whole. The destination's snapshot is unchanged, and no kept file is made.

### Should-fix 2: a body without times was first in line for the budget (Linux)

- `promote_one`: a pending body with no due time that can be read (missing or unreadable) is
  published now, numbered now, instead of waiting forever. The retention check cannot take it.
- `pending_captured`: a capture time that cannot be read counts as none, falling back to the due
  time.
- `expire_tree`: a body whose times cannot be read is not expired.
- `account_tree`: the pending charge is sorted by `pending_captured`, and by `u64::MAX` (last,
  never first) when there is none.
- `promote_all`: a note whose promotion fails is logged and left, and the pass goes on, as on
  Windows.

Together with the merge change, no path now leaves a body judged by times it did not come with.

Difference from main: main left such a body pending and counted it as id 0.

Test (Linux, run): `a_pending_body_without_times_is_published_not_pruned_first_on_linux`. A
bare `pending.snap` beside two dated snapshots, with `max_entries: 2`. The body becomes a
snapshot numbered now, and the budget takes the oldest dated snapshot instead.

### Should-fix 3: Windows errors and unproven frames

- `peek_times` (budget order and expiry's first look) reads the whole body through the sharing
  open and requires `usable`, not just a header. A frame whose header reads but whose text does
  not prove it is kept apart from the budget from the start, so it can no longer sort after good
  snapshots and have them pruned first. Expiry also never takes such a frame as expired. It
  already had to pass `usable` before removal.
- Windows `account_tree`: a size that cannot be read (`listed_meta` error), for any entry, is
  logged and left uncounted. The walk is marked incomplete and does not stop.
- Windows `record_locked`: a body that is held but cannot be set aside or moved to a damaged file
  is left. The recording is published as a snapshot, the same path as a hold failure, through one
  closure (`publish_now`).
- Windows `merge_pending`: a destination body that cannot be held now returns "left" (the old
  folder keeps the source body), as a source hold failure did. It no longer propagates (the
  review's line 1222).

Test (Windows, compiled, not run): `an_unproven_frame_never_pushes_good_snapshots_out_on_windows`.
The test helper `frame` is now shared.

### Should-fix 4: kept files stranded under the old name

- `merge_dirs` makes one more pass over the old folder after the main loop. Any kept or damaged
  file that was not in the first listing (made during the merge) is carried in through
  `merge_file`. One that still cannot move is logged with its full path. Other late arrivals,
  such as a Windows file a sync program delivers mid-merge, still stay for the old folder's own
  maintenance, as r18's `a_merge_leaves_what_arrived_after_its_listing_on_linux` checks.
- Every "stays in the earlier history" log line now uses `path_in`.
- A time record that cannot be retired is logged with its path and no longer aborts the merge.
- With the fallback gone (should-fix 1), a merge no longer creates kept files in the old folder
  at all.
- WINDOWS.md says that anything left in the old folder is logged with its path, and that getting
  it back may mean opening the old note's history folder.

Test (Linux, run): `a_kept_file_made_during_a_merge_is_carried_in_on_linux`. A kept file is
written into the old folder right after the merge lists it. It ends up in the new history, and
the old folder is removed.

### Accumulation

Kept files are not bounded. I considered removing a kept file once it matched a snapshot byte
for byte, but such a removal is again a check followed by an unlink, which the brief rules out
when safety cannot be proven. WINDOWS.md (*Files kept apart*) now says plainly that:
- nothing bounds their growth;
- each Windows version taken in on Linux leaves one, about the size of the note;
- they never push snapshots out, but they do use disk space;
- the log reports them every pass and warns past the history limit;
- deleting them by hand is the user's job.

### Nits

- Windows `keep_whole` logs kept files with their path (`kept_logged`, no longer Linux-only).
- The maintenance total now reads "damaged, set-aside or kept files".
- Patch size: r19's commit was +616/−165 in all: app +457/−165 (`history.rs` +396/−136,
  `WINDOWS.md` +61/−29), plus notes +159. The r20 table below gives the app diff, and the notes
  file is counted separately.

### Not changed, stated plainly

- Linux `record_locked` is as on main. It writes `pending.snap`, then `pending.due`, then
  `pending.at`, so a crash between those writes can pair a new body with an earlier body's
  times. Only merges were in scope, and they no longer write pending times.
- A Linux merge on a filesystem without RENAME_NOREPLACE moves no colliding file. Main renamed
  or copied them there. This is the "leave the original name" rule the review asked for.
- Windows `merge_pending`'s `set_aside` and `keep_whole` failures on the source side still fail
  that note's merge. Its files stay in the old folder.
- On Windows, the new test compiles in both checks but was not run.

## Review r21 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r21.md` (static, of 02a80bf6). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 381 passed, 0 failed, 7 ignored; r20's 383 test names plus the five new Linux tests (388); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Blocker 1: a failed capture read let the due time authorize deletion (Linux)

`pending_captured` now tells an absent capture record apart from one it cannot use. Only an absent
`pending.at` (an earlier build's due-only version) falls back to `pending.due`. A `pending.at`
that is present but cannot be read is an error, as on main. So is one that holds no number, which
main took as absent. No other record can date the body.

- Expiry already maps that error to "not expired".
- Promotion fails for that note, which is logged, and the pass goes on (r20).
- The budget keeps the body apart (should-fix 2).

Test (Linux, run): `a_capture_time_that_cannot_be_read_never_expires_a_fresh_body_on_linux`. A
fresh body sits beside an unreadable `pending.at` (mode 000) and a stale `pending.due` of 1000.
Maintenance with a 1-byte cap leaves the body in place.

### Blocker 2: a replaced source body could get the earlier body's capture (Linux)

New `claim_pending`, used for both bodies of a merge:
1. It records the identities of the body and of its two time records.
2. It reads the capture.
3. It renames the body in one step to a kept name of its own folder (`to_kept`). Nothing else
   writes or removes there, and the second pass of `merge_dirs` carries a source claim left
   behind.
4. It checks the identities again. The capture dates the body only if the claimed file and both
   records are still the files that were read. Otherwise the body is numbered now, a listed
   snapshot that no other body's capture can make old.

The times of the destination's body are retired only when they are tied to it. The test step
`pending-dated` sits between the capture read and the claim.

Test (Linux, run): `a_source_body_replaced_during_a_merge_is_never_given_the_old_capture_on_linux`.
The body and times are replaced at that step. The new text is published numbered from the merge,
not 1000, and survives expiry.

I chose a now-numbered snapshot over a kept file for an untied body. Like a kept file, it is never
removed early, and unlike one it stays listed, which should-fix 1 asks for.

### Should-fix 1: an older identical snapshot could hide a fresh capture (Linux)

A pending body is now held back as a kept file only when a copy is at least as recent:
- a snapshot numbered from its capture on that holds it byte for byte (`find_since`, the rule the
  Windows import uses), or
- the earlier of two identical bodies.

The rule applies to the destination's body and to the incoming one.

Test (Linux, run): `a_fresh_capture_matching_only_an_older_snapshot_stays_listed_on_linux`.
1. The destination has the text at 1000, and its own pending body has it at 2000.
2. The incoming body has it at 9000000.
3. After the merge, maintenance expires 1000.
4. The text is still listed, at 9000000.

### Should-fix 2: an undated body could still be budget-deleted (Linux)

In Linux `account_tree`, a pending body with no usable capture time is charged
`ChargeKind::Leftover`, kept apart from the budget, until promotion publishes it. Before, it was
sorted last but could still be evicted. The maintenance log names these files among those kept
apart.

Test (Linux, run): `an_undated_pending_body_is_never_evicted_on_linux`. Recording is off, so
promotion is skipped, and the cap is 1 byte. The bare body stays.

### Should-fix 3: identical pending bodies took two budget places (Linux)

When the two pending bodies are identical, only the later capture is published. The earlier one
stays a kept file, outside the list and the budget. On equal captures, the incoming body is
published.

Test (Linux, run): `identical_pending_bodies_take_one_place_in_the_budget_on_linux`. This is the
review's case: snapshots at 100 and 400, both bodies holding x at 300 and 500, and a 3-entry cap.
Afterwards, 100, 400 and 500 are listed and one kept file holds x.

### Nit: merge logging

The folder, clock and classify errors in `merge_dirs` now log `path_in(src, name)`. A failed second
listing is logged. WINDOWS.md now says the log gives the full path where the system gives the
folder's path, or the bare name otherwise, and that a failed re-listing is reported.

### Not changed, stated plainly

- A record rewritten in place (same inode) between the read and the check still passes as tied.
  Grove and sync programs replace these files by rename.
- Linux recording still writes the body before its records, as on main. With this round, a stop
  in between can no longer get a fresh body expired through the due time, but it can still leave
  the body with an earlier body's readable times.
- A pending body that is replaced, and so numbered from now, keeps a later number than its real
  capture. It lasts at least as long as it should, never less.
- On Windows nothing changed this round. The Windows checks were rerun.

## Review r22 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r22.md` (static, of e1f0ed21). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 386 passed, 0 failed, 7 ignored; r21's 388 test names, with one renamed (`a_pending_body_without_times_is_published_not_pruned_first_on_linux` is now `a_pending_body_without_times_is_kept_whole_not_pruned_on_linux`), plus the five new Linux tests (393); two r21 tests keep their names with new expectations (a kept file); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

One rule covers most of this round (Linux): **a pending body whose capture time cannot be
established is kept whole under a kept name.** It is never cleared, never numbered from now and
never left in the slot for the next save to replace. Kept files sit outside the list and the
budget, are never removed, and are reported on every pass (as since r19). This replaces r20 and
r21's "publish it numbered now", which the review shows can push dated history out.

### Blocker 1: an in-place refresh could pass the tie check (Linux)

`claim_pending` now reads the body's bytes and both records' bytes before the claim, and again
after it. The capture dates the body only when the identities **and** the bytes are unchanged.
A sync or restore that rewrites the files in place keeps the inodes but changes the bytes, so the
tie breaks. A body whose tie breaks is kept whole as a kept file of the destination; r21 numbered
it from now instead.

The claim now has one fixed name, `pending.claim.kept`, rather than a numbered kept name, so a
later pass can recognise it (should-fix 1).

Tests (Linux, run):
- `a_source_body_refreshed_in_place_during_a_merge_is_kept_whole_on_linux` (new). At the
  `pending-dated` step it rewrites the body and both records in place, and checks that the inode
  is unchanged. The new text is not listed, a kept file holds it, and it survives expiry.
- `a_source_body_replaced_during_a_merge_is_never_given_the_old_capture_on_linux` is the r21
  rename case. It keeps its name and now expects a kept file instead of a now-numbered snapshot.

### Blocker 2: a malformed capture record left the body for the next save (Linux)

- **`promote_one`.** It now reads the capture first. When there is none, or it cannot be read,
  or it holds no number, the body is kept whole (`keep_undated`). Its time records are then
  retired with `drop_name`. This happens on the maintenance pass, whatever the due time says.
  The due time still never dates anything. When the due time is missing or cannot be read, it is
  taken as the capture plus the interval.
- **`record_locked`.** The Linux version does the same before a save would replace or clear the
  slot. So a save with no maintenance before it cannot destroy the body either. The known total
  is then counted again (`forget_ledger`).

Test (Linux, run): `a_malformed_capture_record_never_lets_the_next_save_take_the_body_on_linux`.
Each case has `pending.at` = "not a time" and a reached due time of 1000.
- Note A gets maintenance, then a save.
- Note B gets a save with no maintenance before it.
- After a further maintenance pass, each note has a kept file holding the old text, and the new
  save at 6000.

The r21 mode-000 test, `a_capture_time_that_cannot_be_read_never_expires_a_fresh_body_on_linux`,
keeps its name. It now expects the body in a kept file.

### Should-fix 1: a stopped or failed merge could strand a claim (Linux)

- **Retryable claim.** The claim is `pending.claim.kept`. `recover_claim` runs at the start of
  every claim and every promotion, and promotion also runs for a folder holding only a claim. It
  moves the claim back to `pending.snap`, never over a body there, when the slot is free. With a
  body in the slot, the claim is an earlier body (one a later save would replace on main), so it
  is kept whole under a numbered kept name.
- **Carried by merges.** `merge_file` treats a claim as a pending body. The second pass of
  `merge_dirs` already carries late `.kept` files, so a source claim left by a failed move is
  retried once in the same merge. The source's time records stay while a claim is there.
  `drop_obsolete_meta` counts a claim as a pending body.
- **Order.** Whatever is listed moves first. A body is set aside as the earlier of two identical
  ones only once its representative is in. The destination's times are retired last. A
  retirement error is logged and no longer stops the merge.
- **Logs.** A failed move's error names the claim's actual path ("the pending version waits at
  …"). `merge_dirs` no longer adds the source's `pending.snap` path to a pending error.

Test (Linux, run): `a_claim_left_by_a_stopped_merge_is_resumed_on_linux`.
1. A lone claim with records 5000 is published at 5000 by maintenance.
2. A claim beside a newer body (5500) becomes a kept file, and the newer body is published at
   5500.
3. A source claim is published at 5200 by the next merge.
4. No claim remains.

### Should-fix 2: promotion could clear an undated body (Linux)

This is covered by the rule above. An undated body is kept whole before any duplicate or size
check, so it is never cleared as a copy of the newest snapshot. A dated body over the per-note
limit is still cleared, as on main.

Test (Linux, run, recording on): `an_undated_body_matching_the_newest_snapshot_outlives_it_on_linux`.
A body with no records holds the text of the newest snapshot (1000). After that snapshot expires,
a kept file still holds the text.

### Should-fix 3: a now-numbered merge body could evict dated history (Linux)

`merge_pending_body` no longer numbers anything from now. An undated or untied body becomes a kept
file of the destination, outside eviction.

Tests (Linux, run):
- `an_undated_incoming_body_never_evicts_dated_history_on_linux` (new). The source has an undated
  body; the destination has one dated snapshot at 5000. With a one-entry cap, the
  snapshot at 5000 stays and a kept file holds the undated text.
- r20's `a_pending_body_without_times_is_published_not_pruned_first_on_linux` is renamed
  `a_pending_body_without_times_is_kept_whole_not_pruned_on_linux`. It now expects a kept file,
  and both dated snapshots to stay under the 2-entry cap. Before, it expected a snapshot at 3000
  and the oldest one evicted.

### Nit: merge logging claim

WINDOWS.md now says what a merge logs: each file, folder and record it **fails** to move, and a
failed second listing. It also says what it leaves on purpose without a log line: a symlink or
other entry, or a late file that is not a kept, damaged or claimed file.

### Not changed, stated plainly

- Bodies are compared within the note size limit (`bytes_of`). A body over it cannot be compared,
  so it is never tied and is kept whole.
- A writer that still holds the claimed file open and writes after the second read is not
  detected. The published snapshot is that file. Sync and restore tools replace files or rewrite
  them before closing.
- Undated and untied bodies are now unlisted until someone takes them out of the kept file by
  hand (WINDOWS.md, *Files kept apart*). That is the trade for never letting them push dated
  history out or expire early. They add to the unbounded kept-file growth that r20 documented.
- On a filesystem without `RENAME_NOREPLACE`, `to_kept` fails. There an undated body stays in the
  slot, apart from the budget, and the next save still replaces it, as on main. The failure is
  logged.
- A Windows build sees `pending.claim.kept` as a kept file: it is counted apart and never
  removed. A Windows merge leaves it in the old folder, because its name has no number. No Windows
  code changed this round, apart from that shared name being counted as a pending body in
  `drop_obsolete_meta`. The Windows checks were rerun.
- Linux recording still writes the body before its records, as on main.

## Review r23 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r23.md` (static, of fb116437). Results after
the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 389 passed, 0 failed, 7 ignored; r22's 393 test names, with `a_claim_left_by_a_stopped_merge_is_resumed_on_linux` replaced by `a_claim_left_by_a_stopped_merge_is_kept_whole_on_linux`, plus three new Linux tests (396); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

As the fix request suggests, this round **reduces the state a merge claim carries** rather than
adding a marker:
- A claim is never trusted after the call that made it.
- A rejected claim never waits in memory.
- `Claimed` now exists only for a tied body. Its `number` and `bytes` are no longer optional.

### Blocker 1: a retried claim could take stale records (Linux)

Each case below now ends with the body kept whole, never back beside records that could date it.

| Case | What happens now |
|---|---|
| A body that fails the tie check | `claim_pending` renames it to a numbered kept file of its own folder at once. Nothing else moves first. A source one made during the merge is carried in by the second pass, as before. |
| A claim found later (`recover_claim`) | Only a stop part way through a merge leaves one, and the tie result did not survive the stop. Maintenance keeps it whole as a numbered kept file, whether or not the slot is free. `merge_file` carries one found in the old folder straight across as a kept file. r22 put it back in a free slot, which is the stale-record path the review describes. |
| A move that fails within the merge (`settle_claim`) | Each claim still there is settled before the error is returned. It goes back to the slot only while its records are still the files tied to it (by identity) and the slot is free. Otherwise it is kept whole. |

The second merge walk therefore no longer retries a claim against records.

Tests (Linux, run):
- `a_claim_left_by_a_stopped_merge_is_kept_whole_on_linux` replaces r22's
  `a_claim_left_by_a_stopped_merge_is_resumed_on_linux`. The lone claim has stale records (1000)
  that are past retention at 100000, and it is kept whole, not expired. A claim beside a newer
  body is kept whole, and the newer body is published. A claim in a merged folder is carried as
  a kept file. No claim remains.
- `a_rejected_claim_stays_rejected_when_a_merge_move_fails_on_linux` (new):
  1. At `pending-dated`, the source body is rewritten in place and its stale records are left.
  2. A new test step, `merge-claimed`, makes no-replace renames fail, so the destination's
     publication and its settlement both fail.
  3. The refreshed text is in exactly one kept file, both straight after the merge and after
     maintenance past retention. The destination's claim is kept whole by that pass. No snapshot
     holds the refreshed text, and no claim remains.

### Should-fix 1: a keep that fails stopped recording (Linux)

`record_locked` no longer returns early when `keep_undated` fails. The failure is logged, and when
the body is still in the slot:
- the slot is left untouched: not cleared, not replaced;
- each save of the note is published as a snapshot of its own at once, due or not, with the
  ordinary snapshot writer, which works without `RENAME_NOREPLACE`.

When the save's text equals the newest snapshot, nothing is written, as on main, and the slot
still stays. The r22 notes said the next save replaces the slot on such a filesystem; the review
found the code refused the save instead. Both are gone.

Test (Linux, run): `a_keep_that_cannot_be_made_never_stops_recording_on_linux`. No-replace renames
are refused. One save is due (interval 0) and one is not (interval 1000000, just after the
first). Both are snapshots, at 1000 and 2000, and the undated body is still in the slot.

### Should-fix 2: an older identical snapshot hid a newer capture at promotion (Linux)

`promote_one` now skips publication only when `find_since` finds a snapshot numbered from the
capture on that holds the text: the rule merges use since r21. On main, the newest snapshot stood
in however old it was. This applies to every dated pending body, not only a restored claim, so
the rule is the same everywhere.

Test (Linux, run): `a_pending_body_matching_only_an_older_snapshot_is_still_published_on_linux`.
This is the review's case: a snapshot at 1000 and a pending body captured at 5000, with the same
text. Maintenance runs at 6000 and 8000 with a retention of 6000, and the text is listed at 5000.

### Nit: retry diagnostics

- The promotion wrapper now names the note's folder ("a pending version in … was left for a
  later pass"), not `pending.snap`.
- A failed merge move's error ends with where each claim went:
  - "is back at …/pending.snap",
  - "is kept whole at …",
  - or "waits at …/pending.claim.kept".

  It says nothing more when the claim had already moved, so a flush failure after a rename no
  longer names the old location.
- The second walk's message now reads "a file made during the merge, <path>, was not carried
  in". The only pending file that walk handles now is a claim carried as a kept file from the
  old folder.

### Not changed, stated plainly

- A merge stopped part way leaves a tied body as a kept file. It is unlisted until it is taken
  out by hand. That is the price of never trusting records a stop may have separated from it.
- `settle_claim` checks the records' identities, not their bytes. The bytes were checked once
  when the claim was made.
- In the held-back case (a filesystem without no-replace renames), the undated body stays in the
  slot, apart from the budget, until the note's history is cleared or the filesystem allows the
  keep. Saves are not coalesced while it is there.
- Windows code is unchanged. The checks were rerun.

## Review r24 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r24.md` (static, of ca860bf1). No blocker.
Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 391 passed, 0 failed, 7 ignored (second run; the first failed only in the new test's own folder check, see should-fix 1); r23's 396 test names plus the two new Linux tests (398); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

This is a small follow-up, as the fix request asks. It removes more claim state than it adds.

### Should-fix 1: settlement could put a claim back beside rewritten records (Linux)

`settle_claim` never puts a claim back in the slot. When a merge move fails, each claim still
there goes through `recover_claim`, which keeps it whole as a numbered kept file. It no longer
takes the tied record identities, and `Claimed.times` is used only to retire the destination's
records after a successful merge.

The review offered two fixes: re-check the bytes before putting a claim back, or leave failed
claims out of the slot altogether. I chose the second. A body whose merge failed is unlisted
until it is taken out by hand, but no later record can date it.

Test (Linux, run): `a_claim_whose_move_fails_is_never_put_back_beside_its_records_on_linux`.
1. The source body is tied at 50000.
2. At `merge-claimed`, the source records are rewritten in place to 1, and the destination folder
   is made read-only (mode 555). The move out fails, while the source folder still allows a local
   rename.
3. The merge returns an error, and the source slot is empty.
4. After maintenance at 100000 with a retention of 60000, exactly one kept file holds the text,
   and no claim remains.

A run with `--nocapture` showed where it ends up: the source folder holds the kept file. The
destination's move is refused, and its late carry is refused too. Maintenance then removes the
empty destination folder. The first full run failed only because the test read that removed
folder. It now counts kept files only in folders that exist.

### Should-fix 2: a claim that could not be kept blocked promotion (Linux)

In `promote_one`, a failure in `recover_claim` is logged with the claim's path ("a pending version
waits at …/pending.claim.kept") and promotion goes on with the slot. The claim and the slot are
separate files, so neither waits on the other. `claim_pending` still stops a merge on that error.
On such a filesystem the merge's own claim rename would fail anyway.

Test (Linux, run): `a_claim_that_cannot_be_kept_never_blocks_promotion_on_linux`. No-replace
renames are refused throughout. A stuck claim sits beside a pending body at 5000. Maintenance at
6000 publishes the body at 5000, and the claim still holds its text.

### Nit: post-rename flush errors

There is a new `flush_after(dir, path)`. A flush that fails after a rename has already been made
is logged with where the file now is ("… is in place, but its folder could not be flushed"). It
is no longer returned as the move's failure, so no caller reports a completed move as incomplete.

It is used by `move_free` (both folders), `recover_claim` (and so `settle_claim`) and
`keep_undated`. In `keep_undated`, this also means the records are still retired, and
`record_locked` no longer logs "could not be kept whole" for a body that was kept. The rename is
atomic, so a crash before the flush can only leave the file at its old name.

### Size

r24 is the smallest round in a while. The line-count table gives the counts, including the two
tests.
The full round's size is noted in the review and is not reduced here.

## Review r25 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r25.md` (static, of d2917fd4). No blocker.
Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 392 passed, 0 failed, 7 ignored; r24's 398 test names plus the new Linux test (399); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 1: old destination times could date a later save (Linux)

The fix is in `record_locked` (Linux), on the path that writes a pending version:

1. Before the body is written, the new `retire_records` removes any `pending.at` and
   `pending.due` already there. They hold no note text, and main removes them by name too.
2. The body is written, then `pending.at`, then `pending.due`. Main wrote the due time before the
   capture.

So a stop or a failed write part way always leaves one of these:
- a body with no records: nothing dates it, so the next maintenance pass or save keeps it whole
  (r22);
- a body with only its own capture: the due time is then taken as the capture plus the interval
  (r22).

It can no longer pair a body with an earlier body's times. This covers the failed-merge case in
the review and also main's own split-write window.

When old records cannot be removed, the save is published as a snapshot at once, and the slot and
the records stay as they are. This is the `held_back` path from r23.

Test (Linux, run): `old_pending_times_never_date_a_later_save_cut_off_after_its_body_on_linux`.
This is the review's sequence:
1. A merge's destination moves fail: the destination folder is made read-only at
   `merge-claimed`.
2. Maintenance keeps the destination's claim whole, and its snapshot (900) survives. The old
   times (1000) stay beside it.
3. With a recent clock, the next save inside the interval is cut off after its body. The folder
   is made read-only at a new test step, `pending-body-written`, so the record writes fail.
4. Maintenance at 10000 with a retention of 5000 keeps the new text in a kept file. Before this
   fix, the old capture of 1000 would have expired it.

### Nit: helper documentation

The numbered no-replace description is back on `move_free`. It now says a flush that fails is
logged, not returned. `flush_after` and `retire_records` have their own comments.

### Size

r25 is one rule, one helper, a reordering of two writes, and one test. The line-count table gives
the counts.

## Review r26 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r26.md` (static, of 36d1cbbe). No blocker.
Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 393 passed, 0 failed, 7 ignored; r25's 399 test names plus the new Linux test (400); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 1: a cut-off retirement could backdate the old body (Linux)

`retire_records` now removes `pending.due` before `pending.at`. A stop, or a failed second
removal, then leaves the old body in one of two states:
- with its own capture alone, which still dates it, and its due time is then taken as the capture
  plus the interval (r22);
- with no records at all, so it is kept whole (r22).

It is never left with its due time alone. That is the state where the legacy rule takes the due
time less the interval, and that can be older than the real capture. A test step, `due-retired`,
sits between the two removals.

The held-back fallback is unchanged: when the second removal fails, the save is published as a
snapshot of its own. The old body keeps its capture in that case too.

Test (Linux, run): `a_save_cut_off_while_retiring_old_times_never_backdates_the_old_body_on_linux`.
This is the review's example:
1. The slot holds "old", captured at 1400 with its due time at 1500. The clock is 1000 and the
   interval 500.
2. A save at 1450 is cut off after the due time is removed: the folder is made read-only at
   `due-retired`, so removing `pending.at` and the fallback snapshot both fail.
3. `pending.at` still says 1400.
4. Maintenance at 1700 with a retention of 500 (cutoff 1200, which lies between the inferred
   1000 and the real 1400) leaves "old" in the slot.

### Nit: size

No action. r26 is one reordering, one test step and one test.

## Review r27 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r27.md` (static, of 6fe17abf). No blocker.
Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 393 passed, 0 failed, 7 ignored; the same 400 test names as r26 (one test extended under its name); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 1: a capture-only body could miss its promotion (Linux)

In `promote_one` (Linux), a body with a usable capture but no usable due time is now **due at
once**: its due time is taken as the capture itself, not the capture plus the interval as in r22.
Such a body is the one a save cut off while retiring the old times leaves behind (r26). The next
maintenance pass publishes it under its own capture, before a later save can clear the slot. The
capture keeps dating it for expiry and the budget, as before.

The review asks that a capture-only body be "published or kept" before a later save clears it.
Publishing it at the next pass is the simpler of the two. It keeps the text listed and needs no
new rule in `record_locked`.

A save that comes with no maintenance pass in between still clears the slot, as on main. There,
a pending body is superseded by the next due save, and maintenance runs every 30 seconds.

Test (Linux, run): r26's `a_save_cut_off_while_retiring_old_times_never_backdates_the_old_body_on_linux`
is extended to the review's sequence and keeps its name. The steps:
1. A snapshot with other text sits at 1100.
2. The save at 1450 is cut off after the due record is removed, as in r26.
3. Maintenance at 1550, with a retention of 500, puts the cutoff at 1050. That lies between the
   inferred 1000 and the real 1400.
4. A save of different text at 1600 is followed by another pass.

At the end, the old text is a snapshot at 1400 and the other snapshot is still at 1100. r26's
check at 1700 expected the body to stay in the slot. It now expects publication at 1550, which is
the behaviour asked for.

### Nit: size

No action. r27 changes one line of behaviour and extends one test.

## Review r28 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r28.md` (static, of 340d0f2e). No blocker.
Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 394 passed, 0 failed, 7 ignored; r27's 400 test names plus the new Linux test (401); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 1: an early pass delayed the next save (Linux)

`promote_one` (Linux) still publishes a body with a capture but no usable due time at once (r27).
It no longer writes the recording clock when it does. The clock is written, as on main, only when
the body's own due time was read and reached. An early pass is not a capture of the interval, so
the next save is recorded exactly as main would record it. The same applies to a due record that
cannot be read.

This follows the review's first suggestion: publish the recovered body and leave the recording
clock as it was.

Test (Linux, run): `an_early_pass_on_a_capture_only_body_never_delays_the_next_save_on_linux`.
This is the review's sequence:
1. The clock is 1000 and the interval 500. A snapshot with other text sits at 1100. The pending
   body is captured at 1400, with its due time at 1500.
2. A save at 1450 is cut off after the due record is removed.
3. A pass at 1485 publishes the old text at 1400.
4. B is saved at 1505, then C at 1510, and a pass runs at 1515.

At the end, B is a snapshot at 1505, the old text is still at 1400, and C is pending. Before the
fix, the pass set the clock to 1485, B went into the pending slot, and C replaced it.

The "save before any maintenance pass" window was judged equivalent to main, and this fix does
not touch it.

### Nit: size

No action. r28 changes three lines of behaviour and adds one test.

## Review r29 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r29.md` (static, of a1d71a62). No blocker.
Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 395 passed, 0 failed, 7 ignored; r28's 401 test names plus the new Linux test (402); two tests keep their names with a kept file expected; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 1: an early snapshot shortened a restoring save's retention (Linux)

The review offered two fixes: mark the early copy so the newest-snapshot check skips it, or keep
the later copy. I took the review's other route from r28 instead, which is simpler still. In
`promote_one` (Linux), a body with a capture but no usable due time is **kept whole** as a
numbered kept file at the next pass (`keep_undated`). r27 and r28 published it early under its
capture instead.

A kept file adds nothing to the list and does not touch the recording clock. So:
- a later save of the same text is compared with the same newest snapshot as on main, and is
  recorded with its own retention (r29);
- the next save is timed as on main (r28);
- the body still leaves the slot before a later save can clear it (r27).

The r28 condition on `write_clock` is gone, because the path that needed it no longer publishes.

I also looked at marking early snapshots by a number above the clock, and dropped it. A note's
first save can legitimately leave a snapshot numbered above the clock (`previous` and the new
text in the same millisecond), so later unchanged saves would have been recorded twice.

The trade-off: the recovered body is unlisted until it is taken out of the kept file by hand,
like other bodies no record fully dates (r22). It never expires, and the maintenance log gives
its path. This state comes only from a save cut off between removing the due record and the
capture record (r26).

Tests (Linux, run):
- `a_save_restoring_the_recovered_text_keeps_its_own_retention_on_linux` (new). This is the
  review's sequence: the cut-off save, a pass at 1485, "old" saved again at 1505, and C at 1510.
  "old" is a snapshot at 1505 and C is pending. Expiry at 2000 with a retention of 550 puts the
  cutoff at 1450, between 1400 and 1505, and "old" is still listed at 1505.
- The r26/r27 test (`a_save_cut_off_while_retiring_old_times_never_backdates_the_old_body_on_linux`)
  and the r28 test (`an_early_pass_on_a_capture_only_body_never_delays_the_next_save_on_linux`)
  keep their sequences and names. They now expect the old text in a kept file instead of a
  snapshot at 1400. The r28 test still checks that B is a snapshot at 1505 and C is pending.

## Review r30 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r30.md` (static, of b500c191). No blocker.
Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 397 passed, 0 failed, 7 ignored; r29's 402 test names plus the two new Linux tests (404); the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 1: cleanup reset the clock beside a kept body (Linux)

`drop_obsolete_meta` removes a note's `clock` and pending records once it has no snapshot and no
pending body. On Linux it now leaves the `clock` while a kept file is in the folder. Main kept
the clock while that body was still pending, so the next saves are timed as main times them. The
pending records still go.

I chose any kept file rather than only one kept from this slot: it is simpler, and a kept file
cannot be told apart by its name. A clock that stays longer than it would on main only affects a
save made within one interval of it. Such a save goes pending instead of straight to a snapshot,
and the pending version is published when due, as on main. Windows is unchanged
(`cfg!(not(windows))`).

Test (Linux, run): `keeping_a_capture_only_body_never_resets_the_clock_on_linux`. This is the
review's sequence:
1. Snapshot 900, clock 1000, interval 500, retention 550.
2. The cut-off save at 1450.
3. A pass at 1485 (cutoff 935) keeps "old" whole, removes 900, and leaves the clock at 1000.
4. B is saved at 1490 and goes pending.
5. C is saved at 1505. It is due, so it becomes a snapshot at 1505.
6. D is saved at 1510 and goes pending.

### Should-fix 2: a failed keep left a capture-only body exposed to the next save (Linux)

The guard at the start of `record_locked` (Linux) treats a body as dated only when its capture
can be used **and** its due record can be read. That is the same test promotion uses since r29.
A capture-only body is therefore kept whole before the save, or, when it cannot be kept, held in
the slot (`held_back`): the save is then a snapshot of its own, and the slot is neither cleared
nor replaced.

An earlier build's body with a due time alone still counts as dated. Its capture falls back to
the due time and its due record is readable, so the legacy case is unchanged.

Test (Linux, run): `a_capture_only_body_that_cannot_be_kept_is_held_from_saves_on_linux`.
1. The r26 cut-off save at 1450.
2. No-replace renames are refused for a pass at 1550, a due save at 1600 and a save inside the
   interval at 1620.

At the end, "old" is still in the slot, and the two saves are snapshots at 1600 and 1620. This
also covers a save that comes before the first recovery pass, since the same guard runs on every
save.

### Nit

No action. r30 changes two conditions and adds two tests.

## Review r31 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r31.md` (static, of fde75e52). No blocker.
Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 399 passed, 0 failed, 7 ignored; 406 test names: r30's 404 plus the two new Linux tests, with one r30 test renamed; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 2: a recovered capture-only body now keeps its original due decision (Linux)

A save sets a pending body's due time to the clock plus the interval, or to its capture plus the
interval when there is no clock. While a body is pending, the clock does not move: only a due
save or a promotion sets it, and both clear the slot. So when a cut-off save has retired the due
record, the due time it held can be worked out again.

`promote_one` (Linux) now does that for a body with a capture but no due record. The body stays
pending until that time, then it is published at its capture and the clock is set, as main does.
It is not published early, so the r28 and r29 timing cases stay as they were. The clock is not
advanced at any keep.

A due record or clock that cannot be read still leaves the body kept whole. The save-time guard
from r30 is unchanged: a save that comes first keeps the body whole (or holds it), and is timed
by the clock, as on main.

The cost: an interval changed in settings while the body was pending moves the worked-out due
time with it. Main kept the due time from the save.

Test (Linux, run): `a_recovered_capture_only_body_sets_the_clock_as_main_does_on_linux`. This is
the review's sequence:
1. The r30 cut-off save at 1450, with 1100.snap holding other text.
2. A pass at 1550 publishes "old" at 1400 and sets the clock to 1550.
3. B is saved at 2040 and goes pending.
4. C is saved at 2055. It is due, so it becomes a snapshot at 2055.
5. D is saved at 2060 and goes pending.

### Should-fix 1: an unrelated kept file no longer keeps the clock (Linux)

The r30 exception in `drop_obsolete_meta` is removed. Cleanup again removes the clock, as on main,
once a note has no snapshot and no pending body; kept files do not count.

The r30 case no longer needs the exception, because the interrupted body now stays pending until
its due time: a pending body keeps the clock on both builds. The r30 regression is renamed
`a_capture_only_body_keeps_the_clock_through_cleanup_on_linux`. After the pass at 1485, it now
checks that "old" is still pending and the clock is 1000. Then B goes pending and keeps "old"
whole first, C is a snapshot at 1505, and D goes pending.

New test (Linux, run): `an_unrelated_kept_file_never_keeps_the_clock_on_linux`. This is the
review's sequence, with no pending body:
1. 42.kept, 900.snap and clock 1000.
2. A pass at 1485 removes 900 and the clock.
3. B at 1490 is a snapshot at once, and C at 1495 goes pending.
4. 42.kept is untouched.

### Earlier tests

- r26/r27 (`a_save_cut_off_while_retiring_old_times_never_backdates_the_old_body_on_linux`): the
  1550 pass now publishes "old" at its own capture (1400), not at 1000.
- r28 (`an_early_pass_on_a_capture_only_body_never_delays_the_next_save_on_linux`): "old" is
  still pending after the 1485 pass, and is kept whole by the save at 1505.
- r30 (`a_capture_only_body_that_cannot_be_kept_is_held_from_saves_on_linux`): its pass now runs
  at 1485, before the due time, so the failed keep is tested at the two saves.

### Nit

No separate action. r31 replaces two conditions and adds two tests.

## Review r32 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r32.md` (static, of 9b4e62cf). No blocker.
Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 398 passed, 0 failed, 7 ignored; 405 test names: r31's 406 less the r28 and r29 tests, with four r26–r31 tests replaced or renamed and two new; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

Both findings came from one source: since r25, a Linux save removed the old pending time records
before writing its new body, and r31 then guessed the lost due time back from the clock. r32
removes the removal and the guess.

### Should-fix 1: a failed body write after both removals cost a later revision (Linux)

A Linux save that writes a pending version now writes `pending.due`, then `pending.at`, then
`pending.snap`. Each is staged in a temp file, synced, and renamed over the old file whole
(`write_bytes`). No time record is removed first, and `retire_records` is gone.

If the save is stopped, or a write fails (no space, say), the version before it stays in the
slot with:
- its own due time: the save writes the clock plus the interval, which is the same value while a
  body is pending, unless the interval was changed in between;
- either its own capture, or the save's capture, which is newer.

So it is published, and the clock is set, when main would publish it. The new text only goes in
once its own times are there, so old times never date it (the r25 aim).

The cost: an old body cut off after the new capture time was written is published under the
save's capture (1450 in the tests) instead of its own (1400 on main). Its snapshot is numbered
less than one interval later and kept that much longer.

### Should-fix 2: the worked-out deadline could differ from the saved one (Linux)

The r31 reconstruction is removed. A body with a capture but no due record, or a due record that
holds no number, is now left pending by maintenance, as main leaves a body whose due record holds
no number. It is not published, and the clock stays.

A save still keeps such a body whole before replacing or clearing it (the r30 guard, unchanged),
and the clock times that save as on main. A due record that cannot be read at all (an I/O error)
still keeps the body whole at the pass.

Saves no longer leave a capture-only body. Only an earlier build of this round could have left
one. Since nothing is inferred from the clock now, a changed interval or a merge that advances
the clock no longer moves a pending deadline.

### Tests (Linux, all run)

The six r26–r31 tests that cut a save off between the two removals (`due-retired` step) no longer
apply. The step is now `pending-times-written`, after the save's times and before its body, which
cannot then be written. The tests share one fixture, `cut_off_before_the_body`: clock 1000, "old"
captured 1400 and due 1500, interval 500, and the save cut off at 1450.

- `a_save_cut_off_before_its_body_never_backdates_the_old_body_on_linux` (replaces the r26 test):
  the pass at 1550 publishes "old" at 1450 and sets the clock to 1550.
- `a_cut_off_save_keeps_the_clock_through_cleanup_on_linux` (review r32 #1, the r30 sequence):
  - 900.snap and retention 550.
  - The pass at 1485 keeps "old" pending and the clock at 1000.
  - B at 1490 goes pending, C at 1505 is a snapshot, and D at 1510 goes pending.
- `a_cut_off_save_keeps_its_due_time_on_linux` (review r32 #1 with r31 #2, and r32 #2): 1100.snap
  and a pass at 1550, which publishes "old" and sets the clock to 1550. Then B goes pending, C is
  a snapshot and D goes pending, in two runs:
  - interval 500, with B, C and D at 2040, 2055 and 2060;
  - interval changed to 1000, with B, C and D at 2500, 2560 and 2570.
- `a_body_with_no_due_time_is_left_pending_as_on_main_on_linux` (review r32 #2): a due record of
  "soon", and no due record at all.
  - The pass at 1550 leaves "old" pending and the clock at 1000.
  - B at 1600 keeps "old" whole and is a snapshot, and C at 1610 goes pending.
- `a_capture_only_body_that_cannot_be_kept_is_held_from_saves_on_linux` (r30): the fixture now has
  a hand-made capture-only body; the assertions are unchanged.
- `an_unrelated_kept_file_never_keeps_the_clock_on_linux` (r31): unchanged.
- The r25 test is renamed `old_pending_times_never_date_a_later_save_cut_off_before_its_body_on_linux`.
  A save cut off after its times leaves no new text in the slot.
- Removed: the r28 test (`an_early_pass_on_a_capture_only_body_never_delays_the_next_save_on_linux`)
  and the r29 test (`a_save_restoring_the_recovered_text_keeps_its_own_retention_on_linux`). Both
  depended on a capture-only body left by a cut-off save, which saves no longer leave. Their
  timing cases are covered by the tests above.

### Nit

`WINDOWS.md` no longer promises the timing unconditionally: it names the changed interval as the
exception. This round removes more than it adds.

## Review r33 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r33.md` (static, of d92158c0). No blocker.
Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 401 passed, 0 failed, 7 ignored; 408 test names: r32's 405 with two tests replaced and three new; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 1 and 2: a failed save changed the old body's times (Linux)

Both findings came from r32's order: its first rename put the new due time, and then the new
capture time, in place before the body. If the body write then failed, the old body was left
with a due time from the current clock and interval (finding 1). Its capture also moved from
1400 to 1450 (finding 2).

The fix is one change, in `record_locked` (Linux), on the path that writes a pending version:

1. The text, the due time and the capture time are each written and synced to a temp file (the
   new `stage`, which `write_bytes` now uses too). No live file is touched yet.
2. If any of these writes fails (a full disk, say), the temps made so far are removed and the
   error is returned. The slot's body keeps its own two times, exactly as on main.
3. Only then are the temps renamed into place. Renames need no space.
   - Into an empty slot, the times go before the text (`due`, `at`, body). Old times left in an
     empty slot therefore never date the new text (r25).
   - Over a pending body, the text goes first, then the due time, then the capture (main's
     order). A stop between two renames leaves what main leaves at the same point: the new text
     with the slot's times, which were written within the current interval.

No time record is removed first, and nothing is inferred from the clock (r32). The old body keeps
its own pair of times, so its due time, its capture, its expiry and its de-duplication are as on
main. Nothing is written from the wall clock into the old body's records, so a clock moving
backwards cannot backdate it.

Remaining difference from main: none for a failed write. A stop between two renames over a
pending body (only a crash or a failing rename can cause it) is main's own window, unchanged.

### Tests (Linux, all run)

Shared fixture: `old_pending` sets up clock 1000, "old" captured 1400 and due 1500, and another
snapshot. `save_failing_at(step, interval)` saves "new" at 1450 and makes the folder read-only
from a test step on. The steps are `body-staged`, `due-staged`, `at-staged`, `body-placed`,
`due-placed` and `at-placed`.

- `a_failed_save_keeps_the_old_body_and_its_times_on_linux` (replaces r32's backdating test):
  - the save fails after each of the three temp writes;
  - "old" keeps 1400 and 1500;
  - the pass at 1550 publishes it at 1400 and sets the clock to 1550.
- `a_failed_save_keeps_its_due_time_on_linux` (review #1, changed interval): the interval is 500
  or 1000 before the failed save. The pass at 1550 publishes "old", then B goes pending, C is a
  snapshot and D goes pending, in two runs:
  - interval 500, with B, C and D at 2040, 2055 and 2060;
  - interval 1000, with B, C and D at 2500, 2560 and 2570.
- `a_failed_save_after_a_merge_keeps_its_due_time_on_linux` (review #1, merged clock):
  - merging a note with clock 1300, another snapshot and no pending body sets the clock to 1300
    and leaves due 1500;
  - the failed save leaves both times;
  - the pass at 1550 sets the clock to 1550;
  - C at 2055 is a snapshot and D at 2060 is pending.
- `a_failed_save_lets_the_old_body_expire_as_on_main_on_linux` (review #2, retention boundary):
  - retention 100000;
  - the pass at 101425 (cutoff 1425) expires "old" (capture 1400) and removes the clock;
  - B at 101435 is a snapshot at once, and C at 101445 is pending.
- `a_save_stopped_between_renames_leaves_what_main_leaves_on_linux`: a stop after the body
  rename, or after the body and due renames, leaves "new" with 1400 and 1500, as main would.
- `a_cut_off_save_keeps_the_clock_through_cleanup_on_linux` (r30/r32): now uses a failed body
  write; unchanged otherwise.
- The r25 test (`old_pending_times_never_date_a_later_save_cut_off_before_its_body_on_linux`):
  the empty slot is now stopped after both times are renamed (`at-placed`). There is no new text
  in the slot.
- Unchanged: the r32 test for a due record that is not a number or is missing, the r30 held-body
  test, and the r31 unrelated kept-file test.

### Nit

`WINDOWS.md` now describes the staged writes and the two rename orders. It promises main's
timing for a failed write and main's own state for a stop between renames, and nothing more.
r32's interval caveat is gone, because a failed save no longer changes the old times.

## Review r34 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r34.md` (static, of ed55d42b). No blocker.
Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 402 passed, 0 failed, 7 ignored; 409 test names: r33's 408 plus the new Linux test; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 1: promotion set the clock for a copy of the newest text (Linux)

Since r23, Linux promotion publishes a pending body unless a snapshot numbered from its capture
on already holds the same text, so a copy kept for retention is never one that expires first.
It also set the clock every time it published. Main sets the clock only when the newest snapshot
holds other text, and otherwise just clears the slot.

So when a merge had brought in an older snapshot (1200) of the pending text, SF published a copy
at 1400 and moved the clock to 1550. The next distinct save at 1850 then went pending instead of
becoming a snapshot, and the save after it replaced it.

`promote_one` (Linux) now keeps the two decisions apart:
- The retention copy is written as before, when no snapshot numbered from the capture on holds
  the text.
- The clock is set only when the newest snapshot, read before that copy is written, holds other
  text. That is main's rule.

When the text is too large, neither is written, as on main.

Test (Linux, run): `a_promoted_copy_of_the_newest_text_leaves_the_clock_on_linux`. This is the
review's case:
1. The merge source has clock 1300 and a 1200.snap holding "old". The destination has 1100
   "other", clock 1000, and "old" pending, captured 1400 and due 1500.
2. The merge sets the clock to 1300 and leaves the pending pair.
3. The pass at 1550 keeps a copy of "old" at 1400 and leaves the clock at 1300.
4. B at 1850 is a snapshot at once, and C at 1860 goes pending.

The r33 merge test (distinct source text) still sets the clock to 1550.

### Nit: failure and cleanup claims narrowed

`WINDOWS.md` now says:
- Staging keeps the prior slot on a failed write of any of the three files. On main only a
  failed body write did; a failed time write came after the new body was in place.
- Temp files from a failed write are removed where possible, and otherwise swept by the next
  save of that note.
- A rename can fail (some filesystems need space for one). A failed rename, or a stop between
  two renames over a pending body, leaves main's intermediate state: the new text with the
  slot's earlier times.
- Those earlier times need not be from the current interval after a merge or a changed interval.

The r33 notes above said those times were written within the current interval; that holds only
without a merge or policy change in between. The de-duplication equivalence the r33 notes claim
holds with this fix.

## Review r35 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r35.md` (static, of 7b7d91c3). No blocker.
Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 403 passed, 0 failed, 7 ignored; 410 test names: r34's 409 plus the new Linux test; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 1: an incoming pending body skipped the clock after a merge (Linux)

Since r20, a merge never put an incoming pending body in the destination's slot. It published
the body as a snapshot under its capture during the merge. So a later maintenance pass found no
pending body and never set the clock. That shifted which later saves became snapshots.

The review's case, with interval 500:
1. S.md has 1000.snap, clock 1000, and P pending, captured 1400 and due 1500. A.md has 900.snap
   and clock 900. S.md is moved onto A.md.
2. Main put P in the empty slot with its times and kept clock 1000. The pass at 1550 published
   P at 1400 and set the clock to 1550.
3. Then B (1900) stayed pending, C (2100) was a snapshot, and D (2110) went pending.
4. SF left the clock at 1000, numbered B, and so let D replace C.

`merge_pending_body` (Linux) now handles the case where the destination has no pending body.
A tied incoming body takes the empty slot with its own times, as on main (`take_slot`):
- Its due and capture records are copied first, each replacing the destination's whole. A record
  it lacks is removed from the destination, so no time it did not come with dates it.
- The body goes last, with a no-replace rename from its claim.
- A stop before the body leaves times with no body, which date nothing. The claim stays in the
  source folder, where the next pass keeps it whole, as for any claim found later.

The rest of the merge is unchanged:
- An untied body is still kept whole.
- When both histories have a pending body, both are still published at once.
- The source's times are still retired with the rest.

Test (Linux, run): `an_incoming_pending_body_keeps_main_timing_after_a_merge_on_linux`, the
review's case through D. After the move, A holds P pending at 1400 with due 1500 and clock 1000.
The pass at 1550 lists P at 1400 and sets clock 1550. B goes pending, C is listed at 2100, and
D is pending.

Reworked test (Linux, run): `an_incoming_pending_body_is_never_judged_by_orphaned_times_on_linux`
(r20). The destination has orphaned times (1000) and no body. When the times are copied, the
slot holds the incoming body's own times and still no body. After the move it holds the body with
its own times. Maintenance publishes it at its own capture (9000000), which the expired orphaned
time never removed.

### Nit: sweep and rename outcomes

The source comments (`record_locked`, `stage`, Linux `sweep_tmps`) and `WINDOWS.md` now say:
- Staging keeps the old slot on a failed write of any of the three files. On main only a failed
  body write did; the source comment no longer says main did so for every write.
- Temps a failed write leaves are removed where possible. The next save's sweep is another
  attempt: it ignores a listing or removal that fails.
- Over a pending body, a failed rename or a stop leaves main's state at that point:
  - before the first rename: the old body and both old times;
  - after the body: the new body and both old times;
  - after the due time: the new body and due time, and the old capture.

This corrects the r34 notes above, which described the sweep as certain and joined these states
into one.

## Review r36 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r36.md` (static, of faf9adf2). No blocker.
Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 404 passed, 0 failed, 7 ignored; 411 test names: r35's 410 plus the new Linux test; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 1: two pending bodies still skipped the clock after a merge (Linux)

r35 put an incoming pending body in the destination's slot only when that slot was empty. When
both histories had a pending body, SF still published both at merge time. So no pending body was
left to set the clock, and in the review's case D replaced C.

Main, when both have one, numbers the destination's body, puts the incoming body in the slot and
copies its times. `merge_pending_body` (Linux) now does the same:
1. The incoming body is claimed first.
   - If it is not tied to its records, it is kept whole at once, and the destination's slot is
     left as it is. Main never touches the slot when there is no incoming body.
   - A claim error leaves the destination untouched too.
2. The destination's own body, claimed too, leaves the slot. It is published under its capture,
   or kept whole as a kept file in two cases:
   - it holds the incoming text (main kept that text with the incoming times);
   - a snapshot numbered from its capture on already holds it (r21).
3. The incoming body takes the slot with its own times (`take_slot`).

The earlier rule that listed the later of two identical captures is gone. The incoming body's
times now always win, as on main. The slot lookup whose result the empty-slot path discarded is
gone too.

Tests (Linux, run):
- `an_incoming_pending_body_keeps_main_timing_after_a_merge_on_linux` now runs both the empty
  slot and the review's occupied one. In the occupied case, A has 990.snap, clock 990, and Q
  captured 1200, due 1490. Q is a snapshot at 1200 and P is pending with its own times; then come
  clock 1000, P at 1400, clock 1550, B pending, C at 2100, D pending, and Q still at 1200.
- `renaming_onto_existing_history_keeps_colliding_snapshots_and_both_pendings`: the incoming body
  is in the slot with its capture and due, and the destination's is a snapshot.
- `merging_pending_keeps_the_newer_capture_time`: the incoming body is in the slot with its
  times, before and after maintenance.
- `identical_pending_bodies_take_one_place_in_the_budget_on_linux` and
  `a_fresh_capture_matching_only_an_older_snapshot_stays_listed_on_linux`: maintenance runs past
  the incoming due time, since the body is now published then.
- `a_rejected_claim_stays_rejected_when_a_merge_move_fails_on_linux`: the source is claimed
  first now. A source body rewritten in place is kept whole, and the destination's slot keeps its
  body and times.
- `a_pending_merge_never_gives_its_times_to_another_body_on_linux`: the writer now acts between
  the incoming times and the incoming body. Its fresh body keeps its own times, the no-replace
  rename refuses, and the incoming body is kept whole. The destination's old body is a snapshot
  at 2000.

### Should-fix 2: the slot's times were read again after the tie (Linux)

`take_slot` read the source's records again after the claim had tied them, so a record rewritten
in between dated the body. `bytes_of` also took a read failure for a missing record.

Now:
- A claim (`Claimed`) carries the capture and due bytes that were tied to it, and `take_slot`
  writes those, never reading the records again.
- `claim_pending` reads the records with `record_of`, which tells a missing record (`Ok(None)`)
  from one that cannot be read (`Err`). A read failure, before or after the rename, breaks the
  tie, so the body is kept whole. A due record that cannot be read is never treated as missing,
  so it never leads to the due-minus-interval fallback.

Test (Linux, run): `a_merged_body_is_dated_by_the_times_tied_to_it_on_linux`.
- This is the successful variant of the r24 case. The source's records are rewritten from 50000
  to 1 after the claim. The slot gets 50000, and maintenance at 100000, with a retention of 60000,
  lists the text at 50000.
- A source due record with no read permission leaves the body kept whole, and nothing goes in the
  destination's slot.

`WINDOWS.md`'s Linux merge paragraph is rewritten for both fixes.

One Linux run, under raised load, failed only the timing test
`link_page_tests::a_save_behind_a_note_linking_to_many_new_targets_stays_quick`: a publish hold
took 5.37 ms against its 5 ms limit. This round changes no link code. The final run, the one in
the table, passed it.

## Review r37 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r37.md` (static, of 48e00504). One blocker,
one should-fix, one nit. Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, recreated) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 405 passed, 0 failed, 7 ignored; 412 test names: r36's 411 plus the new Linux test; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Blocker 1: a failed occupied-slot merge could leave a fresh body under the merge's times (Linux)

`take_slot` wrote the incoming times over whatever records the slot held. Only the body's move
refused to replace a file. So a sync or restore could put a fresh body and its own times in the
slot after both claims. Then:
- the merge wrote the incoming times (1000) over the fresh ones (9000000);
- the body's move failed;
- the fresh body was left beside times it never came with, and maintenance expired it.

`take_slot` (Linux) now never writes over anything in the slot:
1. A slot that holds a body is left as it is, and the merge fails. The incoming claim is kept
   whole, as for any failed move.
2. The slot's time records (the displaced body's, or orphans) are retired, each only while it is
   the file read (`drop_name`). One that stays, because it was put there meanwhile, fails the
   merge.
3. The incoming times are staged, then renamed in with a no-replace rename. A writer's time
   record that is already there makes this fail instead of being replaced.
4. The body goes last, as before, with a no-replace rename.

When a step fails, the incoming times already placed are retired by identity. If a body has
appeared in the slot by then, it may stand beside those times, so its times cannot be trusted. It
is kept whole as a numbered kept file (`keep_undated`), never left dated by them. The one check
before the writes is only a shortcut; the no-replace steps and the final check close the race.

One case is not covered. A process stop after the times go in and before the body leaves times
with no body. A body another program then puts in the slot without its own times could be dated
by them. `WINDOWS.md` now says so.

Test (Linux, run): `a_pending_merge_never_gives_its_times_to_another_body_on_linux` now runs the
writer at three points:
- `merge-claimed` (the review's case): the fresh body stays in the slot with its own 9000000
  times and is listed at 9000000 by maintenance at 10000000, retention 5000000.
- `slot-vacant` (after the check, before the old records are retired) and `slot-times-copied`
  (after the incoming times): the fresh body is kept whole, and nothing expires it.

In every case the incoming body is kept whole and the destination's old body is a snapshot at
2000.

### Should-fix 1: a copy kept for retention could evict other text (Linux)

Since r23, promotion publishes a body unless a snapshot numbered from its capture on holds it.
When only an older snapshot held it, a second copy was written. In the r34 fixture (other at 1100,
old at 1200, old pending at 1400), a budget of two entries then removed 1100. Main kept 1100 and
1200, because it writes nothing when the newest snapshot holds the text.

The new `listed_from` helper decides both cases:
- A snapshot from the capture on that holds the text answers yes, as before.
- Otherwise, if the newest snapshot holds the text but is older, it is renamed up to the capture's
  number (or the next free one), never over another file. So the text takes one place in the
  budget, as on main, and is still listed from its later capture.
- A newest snapshot replaced in between moves as it is, and the answer is then no, so a copy is
  written.

`promote_one` (Linux) and the merge's displaced-body decision both use it. A displaced body held
that way stays whole as a kept file, outside the list and the budget, as before.

Tests (Linux, run):
- `a_promoted_copy_of_the_newest_text_leaves_the_clock_on_linux` (r34) maintains at 1550 with
  `max_entries: 2`. Old is listed only at 1400, other stays at 1100, and the clock stays at 1300.
- New: `a_displaced_body_held_by_the_newest_snapshot_takes_one_place_on_linux`. The destination
  has other at 1100, old at 1200 (the newest) and old pending at 1400. An incoming body P takes
  the slot.
  - Old is listed only at 1400, the displaced body is a kept file, and P is pending.
  - Maintenance with room for three entries keeps other at 1100.

### Nit: merge documentation and parity with main

`WINDOWS.md` and the `merge_pending_body` comment now say that main kept the displaced body
unless the newest snapshot held its text, whatever its age. SF checks any snapshot from the
capture on, and moves an older newest snapshot up. The empty-slot failure text now covers a body
that arrives meanwhile, and the stop case above.

Scratch files: a /tmp cleanup removed `/tmp/grove-s1208-sf-logs`, `-scratch` and `-shim` during
this round. The windres shim was recreated as described at the top of these notes.

## Review r38 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r38.md` (static, of 929d5e29). Two blockers,
one should-fix, one nit. Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 408 passed, 0 failed, 7 ignored; 415 test names: r37's 412 plus the three new Linux tests; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Blockers 1 and 2: an interrupted or contested merge left slot times that could not be trusted (Linux)

r37 never wrote over the slot, but two cases remained.

Blocker 1: a writer could finish its body and times once `take_slot` had found the slot empty.
`take_slot` then retired those times as the slot's own and put in the incoming ones. If Grove
stopped there, the next pass dated the fresh body by the incoming due time (1000), with or without
the incoming capture, and expired it. A failed keep of that body had the same result.

Blocker 2: a writer could put only a capture record (1000) over the incoming one before the
incoming body moved in. The body moved in successfully and inherited it.

The fix is a marker, `pending.merge`, in the destination folder:
- `take_slot` puts it in, and syncs the folder, before its first change to the slot. It removes
  it only once the slot holds a body and times known to be tied together.
- After the body moves in, `take_slot` checks that the body and each record are the very files it
  put there, by identity. A record the incoming body lacked must still be absent. A record put
  there meanwhile breaks the tie, and the incoming body is kept whole as a kept file.
- When a step fails:
  - a body found in the slot is kept whole (`keep_undated`);
  - with none, the incoming times already placed are retired.

  The marker goes only once that succeeds, so a failed keep leaves the slot marked.
- `recover_merge` handles a marked slot. It keeps any body whole, whatever its times say, or
  retires the times when there is no body, and only then removes the marker. It runs before
  anything dates the slot:
  - `promote_one`;
  - the Linux `expire_tree`;
  - `record_locked` (a save);
  - `claim_pending` (a later merge).
- While a marker stays, because recovery itself failed:
  - expiry skips that slot;
  - the budget counts its body apart;
  - a save holds the body back and becomes a snapshot of its own.

`relocate` and `maintain` share one lock, so a marker that recovery finds was left by a merge
that stopped or could not finish. A record another program changes after the marker is gone is
beyond what a merge can see, as for any pending body. `WINDOWS.md` and the `take_slot` comment
now give these failure and stop guarantees (the nit).

Tests (Linux, run). A test helper, `merge_with`, stops a merge where it is by panicking in a step
hook inside `catch_unwind`, which leaves the disk as a process stop would.
- `a_merge_stopped_while_installing_never_dates_another_body_on_linux`. This is the review's
  `slot-vacant` writer (fresh, both times 9000000). The merge retires those times and then stops:
  - after its due time (1000), leaving fresh with due 1000 and no capture;
  - after both its times.

  In both, the next maintenance pass at 10000000, with retention 5000000, keeps fresh whole. The
  stopped claim is kept whole too, and the marker is gone. A third case has a save, not
  maintenance, find the marked slot; it also keeps fresh whole.
- `a_failed_keep_after_a_merge_leaves_the_slot_marked_on_linux`. A writer puts fresh in the slot,
  and from then on the filesystem refuses no-replace renames. The body move fails and keeping
  fresh fails, so the slot stays marked. Maintenance after the fault clears keeps fresh whole.
- `a_time_record_arriving_during_a_merge_never_dates_the_incoming_body_on_linux`. A capture of
  1000 arrives with no body, against incoming times of 9000000:
  - after the incoming due time is in, the incoming capture cannot go in;
  - after both, the body moves but is not tied to it.

  Either way the incoming text is kept whole and survives maintenance.

### Should-fix 1: a failed check after the move could still list a second copy (Linux)

After `listed_from` renamed the newest snapshot up to the capture, it checked the result with
`find_since`. That function skips a snapshot it cannot open or read. So a one-off read failure
there looked like "not listed": promotion wrote a copy at 1401, and the budget again removed
1100. The merge path also turned any error into "not listed".

Now:
- After the move, a snapshot that cannot be opened or read is an error, never taken for one that
  holds other text.
- Promotion keeps the pending body whole as a kept file on that error. The kept file is outside
  the list and the budget, and the moved snapshot still holds the text.
- The merge keeps the displaced body whole on any error from `listed_from`
  (`unwrap_or(true)`).

Tests (Linux, run): the r34 two-entry fixture and the r37 displaced-body fixture now also run
with the check of 1400.snap failing once (unreadable during the check only).
- In the r34 fixture the body is kept whole, old is listed only at 1400, other stays at 1100, and
  the clock stays at 1300.
- In the merge fixture the displaced body is kept whole and nothing is listed at 1401.

## Review r39 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r39.md` (static, of e5a1653d). Two blockers,
one should-fix, one nit. Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 410 passed, 0 failed, 7 ignored; 417 test names: r38's 415 plus the two new Linux tests; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Blocker 1: a capture rewritten in place still dated the incoming body (Linux)

The r38 check after the move compared only file identities, so a record truncated and rewritten
in place (same inode, other bytes) passed it. `take_slot` (Linux) now also compares bytes:
- the body's bytes against those read from the claim (`mine.bytes`);
- each record's bytes against the bytes tied to the body (`mine.records`), through `record_of`.

A read failure counts as a mismatch, and a record the body lacked must be surely absent. On any
mismatch the incoming body is kept whole, as for a record replaced by rename.

Test (Linux, run): `a_time_record_arriving_during_a_merge_never_dates_the_incoming_body_on_linux`
now also rewrites `pending.at`, and separately `pending.due`, to 1000 in place just before the
body moves. The incoming text (9000000) is kept whole and survives maintenance at 10000000, with
a retention of 5000000.

### Blocker 2: a marker lookup that failed counted as no marker (Linux)

`marked()` turned every lookup error into "unmarked", so expiry could delete a body the marker
protected. It is replaced:
- A new `lookup` returns `Ok(None)` only when nothing is at the name; a failed lookup is `Err`.
- `mark_state` builds on it and returns `Err` when the marker's presence cannot be told. Every
  caller then treats the slot as marked:
  - expiry skips the slot unless recovery succeeded and the marker is surely gone;
  - the budget counts the body apart unless the slot is surely unmarked;
  - a save keeps the body whole before writing, and holds it back if that fails.
- `recover_merge` uses strict lookups for the body and each record:
  - only a slot known to be empty has its records retired;
  - a record that cannot be looked up, or that stays, leaves everything as it is;
  - a slot entry that is not a file leaves the marker in place.
- `take_slot`'s cleanup after a failure has the same rule: a slot whose state cannot be told
  stays marked, and only a surely empty slot has the incoming times retired.

Tests use a thread-local lookup fault (`fail_lookups_here`, in the style of
`refuse_noreplace_here`). Only strict lookups see it.

Test (Linux, run): `a_marker_that_cannot_be_looked_up_never_dates_its_slot_on_linux`. The state
a merge stopped after both its times leaves (fresh beside 1000, and the marker) runs three cases:
1. With the marker's lookup failing, maintenance at 10000000 (retention 5000000, one entry) leaves
   fresh in the slot.
2. With the body's lookup failing, the same.
3. With the marker's lookup failing, a save first keeps fresh whole.

In all three, the first pass after the fault clears keeps fresh whole and removes the marker.

### Should-fix 1: the check after the move could still miss the moved file (Linux)

`listed_from` verified with `snap_ids`, which skips a name whose lookup fails. So one failed
lookup of the moved 1400.snap still read as "not listed", and a copy at 1401 cost 1100 again. The
restart path, through `find_since` and `bytes_of`, treated unreadable files the same way.

Now:
- `move_free_at` returns the number the file went to. `move_free` keeps its old signature on top
  of it.
- `listed_from` checks that number directly with `snap_strict`.
- It also lists and reads strictly throughout, before the move as well as after, with
  `snap_ids_strict` and `snap_strict`. A lookup, open or read that fails is an error, never a
  miss, so a later pass that finds the moved snapshot unreadable keeps the body whole instead of
  copying it.

Tests (Linux, run):
- The r34 two-entry fixture and the r37 displaced-body fixture now run three modes: no failure,
  the moved 1400.snap unreadable (chmod), and its lookup itself failing, each only during the
  check. With a failure the body is kept whole, nothing is listed at 1401, and 1100 stays.
- New: `a_moved_snapshot_that_cannot_be_looked_up_is_never_copied_on_linux`. This is the restart
  case: the state left by a pass stopped just after the move (1100 other, 1400 old, old still
  pending from 1400). The next pass clears the slot, or keeps the body whole when 1400 cannot be
  looked up. Either way 1100 stays and the clock stays at 1300.

### Nit: guarantees aligned

`WINDOWS.md` and the `take_slot` comment now say:
- the check after the move compares the bytes tied to the version, so a record rewritten in place
  breaks the tie;
- a slot whose marker or body cannot be looked up stays marked, and nothing dates, expires or
  evicts its body;
- a snapshot that cannot be looked up or read, before the move or just after it, keeps the pending
  version whole. The number the snapshot moved to is checked directly.

The Linux run in the table was built before the last edits to the `take_slot` comment and
`WINDOWS.md` (text only). The Windows checks ran on the final source.

## Review r40 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r40.md` (static, of e79d9dea). One blocker,
one should-fix, one nit. Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 411 passed, 0 failed, 7 ignored; 418 test names: r39's 417 plus the new Linux test; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Blocker 1: a save could still clear or replace a marked slot (Linux)

`record_locked` logged a failed recovery and then used ordinary lookups, which turned an error
into "no body". So a save could clear the fresh body (no clock) or rename over it (within the
interval). With only the marker's lookup failing, a successful keep left the marker in place, and
a recent clock could then put new pending text beneath it.

Now the save keeps the slot out of use until it is settled:
- After a recovery attempt, the slot is held back unless the marker is surely gone.
- The body is looked up strictly (`lookup`). A lookup that fails also holds the slot back.
- While held back, the save takes the existing path for a body that cannot be kept: the text is
  written as a snapshot of its own, the clock is set, and the slot is neither cleared nor
  replaced. No pending text is put beneath a marker.
- A body nothing dates is still kept whole first when the slot is settled (r22, r30).

Test (Linux, run): `a_save_never_clears_or_replaces_an_unsettled_slot_on_linux`. It starts from
the state a merge stopped after both its times leaves (fresh beside 1000, and the marker) and
saves "save" at 9500000 in three cases:
1. the body's lookup failing through recovery and the save, with no clock;
2. the same with a recent clock (9499000, interval 60000);
3. only the marker's lookup failing, with a recent clock.

Each time "save" becomes a snapshot at 9500000, and fresh stays in the slot under the marker. Once
the fault clears, maintenance keeps fresh whole, removes the marker, and the save stays listed.

### Should-fix 1: restart could still charge twice or advance the clock (Linux)

Promotion read the newest snapshot with `newest_text` before the strict scan. So a failed read of
the moved 1400 made promotion exit with the body still pending, and the budget then charged 1100,
1400 and the pending body. A skipped lookup of 1400 made `newest_text` answer with 1100's text, so
the clock moved from 1300 to 1550.

Now `listed_from` answers both questions from one strict scan: whether the text is listed, and
whether the newest snapshot held it before any move. Promotion uses only that answer. On any
error the body is kept whole, outside the list and the budget, and the clock stays. The merge
uses the first half of the answer as before.

Tests use new one-shot test faults (`fail_once_here`) that fail the next strict lookup, or the
next strict snapshot read, of a name.

Test (Linux, run): `a_moved_snapshot_that_cannot_be_looked_up_is_never_copied_on_linux` (the
restart fixture) now runs four modes: no failure; 1400's lookup failing throughout; its first
lookup failing; its first read failing. In every case:
- 1100 stays and the clock stays at 1300;
- B at 1850 is a snapshot and C at 1860 goes pending;
- with a failure, the body is kept whole.

### Nit: recovery wording

`WINDOWS.md` and the `recover_merge` comment now say:
- a save neither clears nor replaces an unsettled slot, and writes a snapshot of its own;
- once a body is kept whole, retiring the records beside it is best effort, so one that cannot be
  looked up stays beside an empty slot, and the marker then goes;
- with no body, each record must be retired, or surely absent, before the marker goes;
- the listing and the newest-snapshot comparison come from one strict scan, and an unreadable
  snapshot keeps the body whole and the clock unchanged.

## Review r41 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r41.md` (static, of 214502df). One blocker,
two should-fix. Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 413 passed, 0 failed, 7 ignored; 420 test names: r40's 418 plus the two new Linux tests; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Blocker 1: a failed recovery could still release the slot (Linux)

`record_locked` logged a failed `recover_merge` and then decided only from a second marker
probe. Another program could remove the marker in between, so a failed recovery released the
slot. The save could then clear the unkept fresh body or rename over it. A failed `keep_undated`
was handled the same way: a later absence check replaced its error.

Now each error holds the slot back for this save, whatever a later look finds:
- a failed recovery;
- a failed keep.

The slot is released only when recovery succeeded and the marker is then surely gone. A test step,
`save-recovered`, sits between the recovery and that recheck.

Test (Linux, run): `a_failed_recovery_holds_the_slot_back_for_the_save_on_linux`. Fresh sits
beside 1000 with the marker, and a save of "save" at 9500000 runs with no clock and with a recent
one. The body's lookup fails once, so recovery fails, and the step removes the marker before the
recheck. Fresh stays in the slot with both 1000 records, the marker is gone, and "save" is a
snapshot at 9500000.

### Should-fix 1: restart could evict 1100 before the strict scan (Linux)

A failed lookup of `pending.snap` in `promote_one` was taken for "no body", and the early return
looked like success. A failed read of the body made `promote_all` log the error and go on. Either
way the pruning in the same pass counted 1100, 1400 and the dated pending copy of 1400 against
two places, and deleted 1100.

Now:
- `promote_one` looks the body up strictly (`lookup`), so a failure is an error.
- Linux `promote_all` collects each note whose promotion failed.
- Maintenance prunes with `prune_notes_except`, which leaves those notes out of the pass's budget:
  they are neither counted nor evicted.
- After such a pass the ledger is let go (`forget_ledger`) rather than remembered with a partial
  total.
- `prune_notes` (used after imports) is `prune_notes_except` with no exclusions.
- Windows is unchanged.

Test (Linux, run): `a_moved_snapshot_that_cannot_be_looked_up_is_never_copied_on_linux` gains
two modes on the restart fixture. In both, the slot body fails once during the 1550 pass:
- its lookup;
- its read (a test hook before the body read in promotion).

After that pass, old is still pending and 1100 stays. A second pass at 1550 settles the note.
The same assertions as the other modes then hold:
- no pending body, old only at 1400, 1100 still there;
- no kept file;
- the clock at 1300;
- B at 1850 is a snapshot and C at 1860 goes pending.

### Should-fix 2: a second body classification could reverse the install order (Linux)

The install order inside the interval came from a second, non-strict `classify` of
`pending.snap`. If that call failed (EIO), an occupied slot was taken for an empty one. Both new
times then went in first, so a stop or a failed final rename dated the old text as the new
capture.

Now the one strict lookup at the head of the save decides both:
- whether to hold the slot back (an error holds it back, and the save takes the independent
  snapshot path);
- whether the slot is filled, which sets the install order.

There is no second classification.

Test (Linux, run): `a_save_never_takes_an_unknown_slot_for_an_empty_one_on_linux`. A dated
pending "old" is captured at 1400, due 1500, beside 1100. A save of "new" at 1450, inside the
interval, runs with the slot's lookup failing once. "old" keeps its own times, and "new" is a
snapshot at 1450.

### Documentation

`WINDOWS.md`:
- a failed recovery or keep holds the slot back whatever a later look finds;
- whether the slot holds a version is looked up once, and an unknown slot is never taken for an
  empty one;
- a note whose promotion fails is left out of that pass's budget.

## Review r42 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r42.md` (static, of 5a819505). No blocker,
two should-fix, one nit. Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 414 passed, 0 failed, 7 ignored; 421 test names: r41's 420 plus the new Linux test; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

All three findings had one cause: r41 left a whole unsettled note out of the budget, and only
for a failed `promote_one`. One simpler rule now replaces that.

The rule: in a maintenance pass, only the **pending body** of an unsettled note is left out of
the budget (neither counted nor evicted). Its snapshots still count, and its kept and damaged
files are still reported. The duplicate the budget could charge twice is always that body (a
dated pending copy beside a snapshot of the same text), so leaving out the body alone is enough.

### Should-fix 1: a skipped folder still allowed early eviction (Linux)

Linux `promote_all` told folders apart with `classify(..).ok()`. An error skipped the note's
folder silently, with no promotion and no exclusion, and pruning then evicted 1100. Now the
folder is looked up strictly (`lookup`). On an error it is logged and named in `unsettled`, and
`prune_notes_except` leaves out the pending bodies of every note in or beneath it.

Test (Linux, run): `a_moved_snapshot_that_cannot_be_looked_up_is_never_copied_on_linux` gains
the mode `folder-lookup-once`, where A.md's lookup in the parent fails once during the 1550 pass.
After that pass, old is still pending and 1100 stays. The next pass at 1550 settles it, and the
same clock (1300) and save assertions (B at 1850 a snapshot, C at 1860 pending) hold.

### Should-fix 2: a keep that always fails exempted a note's snapshots (Linux)

With r41's whole-note exclusion, an undated body that can never be kept (no no-replace moves)
failed promotion on every pass. Each time, all of that note's snapshots were dropped from the
budget, while every save added another one. Under the new rule only the pending body is left
out. An undated body is already a Leftover charge, so it never counted, and the snapshots are
budgeted as ever.

Test (Linux, run): `a_body_that_cannot_be_kept_never_frees_its_snapshots_from_the_budget_on_linux`
covers an undated `pending.snap` with no-replace moves refused for the whole test. It makes four
saves (1000 to 4000), each followed by maintenance with room for two entries. Each save is a
snapshot of its own, each pass leaves exactly the two newest, and the undated body stays whole in
the slot.

### Nit: unsettled notes dropped out of the disk-use warnings

r41 filtered unsettled notes before the leftovers were split off, so their kept and damaged files
vanished from `report_apart`. Under the new rule only Pending charges are removed, and Leftover
charges always reach the report.

### Checks

The first Windows checks warned that the new test helper `snap_ids_in` was unused there. It is now
`#[cfg(not(windows))]`. The Linux tests and both Windows checks were then run again, and those
reruns are the results above (same 421 test names).

### Documentation

`WINDOWS.md`: on Linux, the pending version of a note whose promotion fails, or of any note in a
folder whose kind cannot be told, is left out of that pass's budget. Its snapshots still count,
and its kept-apart files are still logged.

## Review r43 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r43.md` (static, of 446da28a). No blocker,
one should-fix, two nits. Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 415 passed, 0 failed, 7 ignored; 422 test names: r42's 421 plus the new Linux test; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 1: a duplicate could evict distinct history between passes (Linux)

r42 left an unsettled pending body out of the budget only in the pass where promotion failed.
A later call that prunes without promoting rebuilt the charges from disk and counted the duplicate
again. Two such calls:
- maintenance with recording off;
- a restore's `preserve`, of that note or of any other.

With the state the folder-lookup fault leaves (1100 "other", 1400 "old", "old" still pending from
1400), either call counted three entries against two and removed 1100. A stop just after a
promotion moved the newest snapshot up leaves the same state.

Now the rule sits where every Linux budget walk charges entries (`account_tree`): a dated pending
body takes no place of its own when one of the note's snapshots already holds its text, either
one numbered from its capture on or the newest one (`represented`). Those are the very snapshots
promotion lets stand for it ([`listed_from`]), so promoting it adds no entry. Details:
- Only a snapshot of the same size is read.
- If the body or such a snapshot cannot be read, the body is not counted either, so the budget
  errs toward keeping history, and the next walk counts again.
- Distinct pending bodies and all snapshots are charged as before.
- Maintenance with recording off still promotes nothing.
- r42's exclusion of an unsettled note's pending body stays.

Test (Linux, run): `a_pending_body_a_snapshot_holds_is_never_charged_twice_on_linux`. It starts
from 1100 "other", clock 1300, and "old" pending from 1400, and runs one call at 1551:
- maintenance with recording off, cap 2, beside 1400 "old";
- preserve A.md "old" (already held by 1400), cap 2;
- preserve B.md "b" (a third distinct entry), cap 3;
- maintenance with recording off beside an older newest snapshot 1300 "old", cap 2;
- the control: a distinct pending body "dis", the same size as "old", beside 1400 "old", with
  recording off, cap 2.

In the first four cases 1100 survives and the body stays pending. The next enabled pass at 1560
then lists "old" once, at 1400, with 1100 still there. In the control the distinct body is
charged and 1100 is evicted, as before.

### Nits

- The text-matching comment is back on `snapshots_holding`, and `snap_ids_in` says it returns
  every numbered snapshot. The optional nested-folder and sibling-prefix fixture was not added.
- `WINDOWS.md`: one sentence for the new rule. The optional move of recovery internals out of the
  guide was not done, to keep the patch small.

## Review r44 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r44.md` (static, of e6de3f8a). No blocker,
one should-fix, two nits. Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 416 passed, 0 failed, 7 ignored; 423 test names: r43's 422 plus the new Linux test; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 1: a pending body with only a due time could still be charged twice (Linux)

Older pending files store only a due time (`pending.due`, no `pending.at`). Promotion and expiry
infer the capture as the due time less the interval, but the budget walk passed interval 0. So
r43's `represented` searched for a match only from the due time on. A snapshot between the
inferred capture and the due time, other than the newest, was missed, and the duplicate was
charged.

Example: 1100 "other", 1400 "old", 1500 "new", pending "old" due 1900, interval 500, cap 3.
Maintenance with recording off, or a preserve, evicted 1100. The next enabled pass then inferred
capture 1400, found "old" there, and added nothing, leaving two versions where three fit.

Now the Linux `account_tree` takes the policy interval (from `prune_notes_except`), and
`represented` judges from the capture promotion infers (`pending_captured(dir, interval)`). The
sort key of such a body stays its due time, as on main, so the order distinct legacy bodies are
evicted in is unchanged.

Test (Linux, run): `a_due_only_pending_body_a_snapshot_holds_is_never_charged_twice_on_linux`
uses the example above and runs one call at 1950:
- maintenance with recording off;
- preserve A.md "new".

In both, 1100 survives. The enabled pass at 1960 then clears the pending body and leaves 1100,
1400 and 1500. In the control, the only "old" is 1300: before the inferred capture, and not the
newest. Promotion would list it again, so it is charged, and 1100 is evicted.

### Nits

- `represented` no longer scans every charge gathered so far. `account_tree` collects the folder's
  own snapshots, as (id, bytes), while listing it and passes only those.
- The `WINDOWS.md` cleanup stays open, to keep the patch small. One sentence is added for the
  inferred capture.

## Review r45 fixes

Review: `/mnt/build/grove-s1208-sf-review/REVIEW_SF_r45.md` (static, of bde41dac). No blocker,
two should-fix, one nit. Results after the fixes:

| check | result |
|---|---|
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | 0 errors; the 5 baseline warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (scratch windres shim, as before) | 0 errors; the 5 baseline warnings |
| Linux `cargo test` | 416 passed, 0 failed, 7 ignored; 423 test names, the same as r44's; the 5 baseline warnings |
| `npm test` | not rerun: no page, script or package file changed (backend only) |

### Should-fix 1: distinct due-only versions displaced different history than the round base (Linux)

On the round base (dbcbdbfb), the budget sorts a pending body by its `pending.at` alone, and by 0
when that record is absent. So an older body with only a due time is removed before any snapshot.
Since an earlier round, Linux accounting has used `pending_captured(dir, 0)`, the due time, as the
key. A distinct due-only body then sorted after 1100, and 1100 was removed instead. The r44 notes
and comment wrongly called that order main's.

Now a valid due-only body sorts at 0 again, as on the base. Its inferred capture (the due time
less the interval) is kept apart and used only to tell whether a snapshot stands for it. A body
that cannot be dated, or is marked, stays a Leftover, never charged or removed.

### Should-fix 2: a failed second read of the due time could reproduce the r44 eviction (Linux)

Accounting read the records twice: once to tell whether the body is dated, once for the inferred
capture. If the second read failed, it silently fell back to the due time, and the duplicate was
charged.

Now `pending_dating` reads the record that applies once (`pending.at`, or else `pending.due`) and
returns both answers, `captured` and `sort_key`. `pending_captured` is built on it, so promotion,
expiry and accounting share one parse rule. A read that fails leaves the body apart.

### Tests

Test (Linux, run): `a_due_only_pending_body_a_snapshot_holds_is_never_charged_twice_on_linux` (the
r44 fixture: 1100 "other", 1400 "old", 1500 "new", pending "old" due 1900, interval 500, cap 3)
now has five cases:
- maintenance with recording off, and a preserve of A.md "new": 1100, 1400 and 1500 survive, as
  before.
- **read fault** (new): maintenance with recording off, with a one-shot read fault on
  `pending.due` armed at a new test step `pending-accounted`, just before accounting reads the
  body's dating. The test asserts the fault was used up. The body is left apart, and 1100, 1400
  and 1500 survive. The enabled pass at 1960 then clears the body and keeps the three snapshots.
- **controls** (updated): the only "old" is 1300 (before the inferred capture, not the newest),
  with pending "old" or a distinct "dis". The body is charged, sorts first, and is the one
  removed; 1100, 1300 and 1500 all survive. r44's control asserted the opposite.

To support the read-fault case, `read_file_opt` honours the one-shot read faults in tests. No
other test changed.

### Nit

The `WINDOWS.md` reorganisation stays open, to keep the patch small. Its r44 sentence now says a
due-only version is still removed before any snapshot, and that its times are read once per walk,
with an unreadable one left apart.

### Checks

The first Linux run passed (416) before the "fault was used up" assertion was added. All checks
were then run again, and those results are above.

## Integration with main 78f0527b

Instructions: `/mnt/build/grove-s1208-sf-review/INTEGRATE_MAIN_SF.md`, after review r46 passed
(2ff2c260). `git merge 78f0527b` into `rebuild/s1208-sf`: main was 275 commits ahead of the merge
base dbcbdbfb. Nothing was pushed, and main itself was not touched.

### Conflict: `src-tauri/src/vault.rs` (`Vault::open_expecting`)

There was one conflict, at the root resolution:
- SF had replaced `root.canonicalize()` with `fsutil::canonical(&root)`, so on Windows the root
  takes the plain `C:\…` / `\\server\share\…` form wherever that names the same place (review r1).
- Main (S1208 SI r8, r10) kept `canonicalize()` and added two checks after it: refuse a root that
  is not valid Unicode, and refuse a new folder that now resolves somewhere other than `expect`.

Resolved as `fsutil::canonical` followed by both of main's checks, unchanged.

### Follow-on fix in the auto-merged `src-tauri/src/lib.rs`

Main's new Create flow resolves the parent (`unicode_root`) and the folder it made (`made_in`) with
`canonicalize()`, and passes the folder made to `Vault::open_expecting` as `expect`. On Windows
that gives the `\\?\` form, which would never equal the parent checked or the plain root the open
now resolves, so every Create would be refused there. Both now use `fsutil::canonical`, which is
the same as `canonicalize()` on Linux, so Linux behaviour is unchanged.

That was not enough on its own: the plain form depends on each path's own length, so a short
parent and a child of 248 characters or more came out in different forms, and Create refused the
folder it had just made. See "Integration review r1 fix" below.

Otherwise `lib.rs` keeps both sides: what it adds to main is SF's changes plus these two calls.
`src-tauri/src/tests/queue_exit.rs` keeps SF's one-line change (the write reply's extra layer) on
top of main's.

### Warnings from main

Main leaves some functions unused, which cargo now reports as dead code:
- on every target: `fsutil::create_vault_dir` and `Vault::open` (Create no longer uses them;
  `open` is reported together with the SF-baseline `note_version`/`write_config`);
- on Windows only: `pdf_export::pdf_file_name` and `default_dir` (main's Export to PDF is
  Linux-only; Windows falls back to `window.print()`).

They are left as main has them. So the warning baseline is now 6 on Linux and 8 on Windows,
where it was 5 everywhere.

### `WINDOWS.md`

Two items were added to the limitations list:
- Export to PDF uses the browser's print dialog on Windows.
- Create resolves the parent, the folder made and the vault opened by the same rule (corrected in
  "Integration review r1 fix": the same rule does not always give the same form).

### Checks (all through gheavy, one at a time)

| check | result |
|---|---|
| Linux `cargo test --offline` | 433 passed, 0 failed, 8 ignored; 441 test names: r45's 423, none lost, plus 18 from main; 6 warnings, all dead code: the 5 baseline (`note_version`/`write_config` now reported with `open`) plus `create_vault_dir`, both new ones from main |
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | clean; 8 dead-code warnings (the 6 above plus `pdf_file_name`, `default_dir`), plus the usual 2 "GNU compiler is not supported" lines |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (windres shim) | clean; the same 8 warnings |

## Integration review r1 fix

Instructions: `/mnt/build/grove-s1208-sf-review/FIX_SF_int1.md` (review of 7a434631: FAIL, one
should-fix).

### Windows Create at the plain-path length limit

`fsutil::canonical` gives the plain form only below 248 UTF-16 units. With a parent below the limit
and a new folder at or above it, `made_in` got `C:\...` for the parent checked and `\\?\C:\...` for
the folder made, so their parents never compared equal and Create refused its own folder.

- `fsutil::plain_form(real)` is the conversion split out of `canonical`. It works on an already
  resolved path and never looks at the disk; off Windows it changes nothing.
- `made_in` puts the made folder's parent through `plain_form` before comparing it with the parent
  checked (`is_child_made`). The path is not followed again, and the leaf name is still compared.
- `made_in` still returns the full canonical child, which is what `Vault::open_expecting` resolves
  to and compares with.

### Tests

- `a_plain_windows_parent_can_have_a_child_too_long_for_the_plain_form` (new, runs on Linux): a
  child of 247 converts, one of 248 does not, and the parent converts in both cases.
- `a_folder_made_at_the_plain_path_limit_is_in_its_checked_parent_on_windows` (new, Windows only):
  at 247 and 248 the right parent is accepted, and a different parent or name is refused. **It is
  only type-checked here; it has not been run on Windows.**
- `a_root_that_moved_while_it_was_created_is_refused` (existing, runs on Linux) covers a parent that
  really changed, through `made_in` itself.

The `WINDOWS.md` Create item now states the length rule.

### Checks (all through gheavy, one at a time)

| check | result |
|---|---|
| Linux `cargo test --offline` | 434 passed, 0 failed, 8 ignored; 442 test names: the integration's 441, none lost, plus the new one; the same 6 warnings |
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | clean; the same 8 warnings, plus the usual 2 "GNU compiler is not supported" lines |
| `cargo check --lib --tests --target x86_64-pc-windows-gnu` (windres shim) | clean; the same 8 warnings |

## Line counts

Integration review r1 fix against 7a434631 (`git diff --numstat 7a434631 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 4 | 3 |
| `src-tauri/src/fsutil.rs` (tests included) | 22 | 3 |
| `src-tauri/src/lib.rs` (tests included) | 31 | 3 |
| **total** | **57** | **9** |

Net +48, plus this notes file.

Integration commit (merge of main 78f0527b) against 2ff2c260: 164 files under `rebuild/app`,
+19274 -503, nearly all main's. Changes beyond either side: the `vault.rs` resolution (one
`fsutil::canonical` call kept in main's block), two `fsutil::canonical` calls with comments in
`lib.rs`, and 5 lines in `WINDOWS.md`.

Review r45 commit against bde41dac (`git diff --numstat bde41dac -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 2 | 1 |
| `src-tauri/src/history.rs` (tests included) | 74 | 33 |
| **total** | **76** | **34** |

Net +42 for r45 (one read dates a pending body for the budget; a due-only body sorts first again, as on the round base; one test reworked), plus this notes file.

Review r44 commit against e6de3f8a (`git diff --numstat e6de3f8a -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 3 | 1 |
| `src-tauri/src/history.rs` (tests included) | 65 | 13 |
| **total** | **68** | **14** |

Net +54 for r44 (the budget walk judges a due-only pending body from the capture promotion infers, against the folder's own snapshots only; one new test), plus this notes file.

Review r43 commit against 446da28a (`git diff --numstat 446da28a -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 4 | 1 |
| `src-tauri/src/history.rs` (tests included) | 85 | 3 |
| **total** | **89** | **4** |

Net +85 for r43 (a dated pending body a snapshot already holds takes no place in any Linux budget walk; one new test), plus this notes file.

Review r42 commit against 5a819505 (`git diff --numstat 5a819505 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 5 | 2 |
| `src-tauri/src/history.rs` (tests included) | 72 | 18 |
| **total** | **77** | **20** |

Net +57 for r42 (only an unsettled note's pending body leaves the budget; a folder whose kind cannot be told is unsettled; one new test, one extended), plus this notes file.

Review r41 commit against 214502df (`git diff --numstat 214502df -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 10 | 4 |
| `src-tauri/src/history.rs` (tests included) | 131 | 15 |
| **total** | **141** | **19** |

Net +122 for r41 (a failed recovery or keep holds the slot back; an unfinished promotion is left out of the pass budget; one strict slot lookup sets the install order; two new tests, one extended), plus this notes file.

Review r40 commit against e79d9dea (`git diff --numstat e79d9dea -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 15 | 10 |
| `src-tauri/src/history.rs` (tests included) | 134 | 36 |
| **total** | **149** | **46** |

Net +103 for r40 (a save leaves an unsettled slot alone and writes its own snapshot; promotion takes listing and newest equality from one strict scan; one new test, one reworked), plus this notes file.

Review r39 commit against e5a1653d (`git diff --numstat e5a1653d -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 15 | 11 |
| `src-tauri/src/history.rs` (tests included) | 265 | 90 |
| **total** | **280** | **101** |

Net +179 for r39 (the merge check compares bytes; a lookup that fails is never taken for absence, of the marker, the slot or a moved snapshot; two new tests, four reworked), plus this notes file.

Review r38 commit against 929d5e29 (`git diff --numstat 929d5e29 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 19 | 9 |
| `src-tauri/src/history.rs` (tests included) | 368 | 94 |
| **total** | **387** | **103** |

Net +284 for r38 (a merge marks the slot until its body and times are tied, and recovery keeps a marked body whole; an unreadable check after a move keeps the body whole; three new tests, two reworked), plus this notes file.

Review r37 commit against 48e00504 (`git diff --numstat 48e00504 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 25 | 14 |
| `src-tauri/src/history.rs` (tests included) | 192 | 70 |
| **total** | **217** | **84** |

Net +133 for r37 (the merge never writes over the slot and keeps an uncertain body whole; a text the newest snapshot holds is moved up, not copied; one new test, two reworked), plus this notes file.

Review r36 commit against faf9adf2 (`git diff --numstat faf9adf2 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 25 | 28 |
| `src-tauri/src/history.rs` (tests included) | 206 | 157 |
| **total** | **231** | **185** |

Net +46 for r36 (an incoming pending body takes an occupied slot too, dated by the times tied to it; one new test, seven reworked), plus this notes file.

Review r35 commit against 7b7d91c3 (`git diff --numstat 7b7d91c3 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 22 | 12 |
| `src-tauri/src/history.rs` (tests included) | 99 | 21 |
| **total** | **121** | **33** |

Net +88 for r35 (a tied incoming pending body takes an empty slot with its own times, as main; one new test, one reworked), plus this notes file.

Review r34 commit against ed55d42b (`git diff --numstat ed55d42b -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 13 | 6 |
| `src-tauri/src/history.rs` (tests included) | 41 | 4 |
| **total** | **54** | **10** |

Net +44 for r34 (Linux promotion sets the clock by the newest-text rule, as main; one new test), plus this notes file.

Review r33 commit against d92158c0 (`git diff --numstat d92158c0 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 6 | 6 |
| `src-tauri/src/history.rs` (tests included) | 180 | 56 |
| **total** | **186** | **62** |

Net +124 for r33 (a Linux pending save stages all three files before any rename; new tests for the changed interval, merged clock, retention boundary and stops between renames), plus this notes file.

Review r32 commit against 9b4e62cf (`git diff --numstat 9b4e62cf -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 16 | 18 |
| `src-tauri/src/history.rs` (tests included) | 115 | 223 |
| **total** | **131** | **241** |

Net -110 for r32 (a Linux save writes its times before its body and removes none; the r31 reconstruction removed), plus this notes file.

Review r31 commit against fde75e52 (`git diff --numstat fde75e52 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 6 | 6 |
| `src-tauri/src/history.rs` (tests included) | 100 | 36 |
| **total** | **106** | **42** |

Net +64 for r31 (two new Linux tests; a capture-only body takes its due time from the clock, the r30 kept-file clock exception removed), plus this notes file.

Review r30 commit against b500c191 (`git diff --numstat b500c191 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 5 | 4 |
| `src-tauri/src/history.rs` (tests included) | 89 | 3 |
| **total** | **94** | **7** |

Net +87 for r30 (two new Linux tests; the clock stays beside a kept file, capture-only bodies guarded before a save), plus this notes file.

Review r29 commit against a1d71a62 (`git diff --numstat a1d71a62 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 5 | 4 |
| `src-tauri/src/history.rs` (tests included) | 56 | 20 |
| **total** | **61** | **24** |

Net +37 for r29 (one new Linux test; a capture-only pending body kept whole instead of published early), plus this notes file.

Review r28 commit against 340d0f2e (`git diff --numstat 340d0f2e -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 3 | 1 |
| `src-tauri/src/history.rs` (tests included) | 46 | 3 |
| **total** | **49** | **4** |

Net +45 for r28 (one new Linux test; an early promotion leaves the recording clock as it was), plus this notes file.

Review r27 commit against 6fe17abf (`git diff --numstat 6fe17abf -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 2 | 2 |
| `src-tauri/src/history.rs` (tests included) | 15 | 7 |
| **total** | **17** | **9** |

Net +8 for r27 (one test extended; a capture-only pending body is due at once), plus this notes file.

Review r26 commit against 36d1cbbe (`git diff --numstat 36d1cbbe -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 3 | 2 |
| `src-tauri/src/history.rs` (tests included) | 45 | 4 |
| **total** | **48** | **6** |

Net +42 for r26 (one new Linux test; the due record retired before the capture record), plus this notes file.

Review r25 commit against d2917fd4 (`git diff --numstat d2917fd4 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 8 | 2 |
| `src-tauri/src/history.rs` (tests included) | 74 | 6 |
| **total** | **82** | **8** |

Net +74 for r25 (one new Linux test; old pending times retired before a pending body is written, capture written before due), plus this notes file.

Review r24 commit against ca860bf1 (`git diff --numstat ca860bf1 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 9 | 7 |
| `src-tauri/src/history.rs` (tests included) | 102 | 33 |
| **total** | **111** | **40** |

Net +71 for r24 (two new Linux tests; a failed claim is always kept whole, a stuck claim never blocks promotion, flushes after a made move only logged), plus this notes file.

Review r23 commit against fb116437 (`git diff --numstat fb116437 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 22 | 13 |
| `src-tauri/src/history.rs` (tests included) | 231 | 90 |
| **total** | **253** | **103** |

Net +150 for r23 (three new Linux tests, one replaced; claims never trusted after their call, recording goes on when a keep fails, promotion dedupes only against a copy at least as recent), plus this notes file.

Review r22 commit against e1f0ed21 (`git diff --numstat e1f0ed21 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 38 | 24 |
| `src-tauri/src/history.rs` (tests included) | 313 | 84 |
| **total** | **351** | **108** |

Net +243 for r22 (five new Linux tests, one renamed; undated or untied pending bodies kept whole, claims retryable, ties checked by content), plus this notes file.

Review r21 commit against 02a80bf6 (`git diff --numstat 02a80bf6 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 27 | 18 |
| `src-tauri/src/history.rs` (tests included) | 214 | 39 |
| **total** | **241** | **57** |

Net +184 for r21 (five new Linux tests; pending bodies claimed before they are dated, undated bodies kept apart), plus this notes file.

Review r20 commit against d7349001 (`git diff --numstat d7349001 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 47 | 23 |
| `src-tauri/src/history.rs` (tests included) | 312 | 143 |
| **total** | **359** | **166** |

Net +193 for r20 (five new tests, one rewritten; incoming pending versions published, no replacing fallback), plus this notes file.

Review r19 commit against 24dc3238 (`git diff --numstat 24dc3238 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 61 | 29 |
| `src-tauri/src/history.rs` (tests included) | 396 | 136 |
| **total** | **457** | **165** |

Net +292 for r19 (five new tests and one replaced; kept files instead of unproven removals), plus this notes file.

Review r18 commit against 4695f012 (`git diff --numstat 4695f012 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 51 | 15 |
| `src-tauri/src/history.rs` (tests included) | 493 | 158 |
| `src-tauri/src/win.rs` | 19 | 0 |
| **total** | **563** | **173** |

Net +390 for r18 (six new tests; Linux merges move instead of copy-and-remove, names retired only through a claim), plus this notes file.

Review r17 commit against f550893e (`git diff --numstat f550893e -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 70 | 35 |
| `src-tauri/src/history.rs` (tests included) | 422 | 124 |
| **total** | **492** | **159** |

Net +333 for r17 (six new tests; one usability rule, merges retire only what they moved), plus this notes file.

Review r16 commit against 6ff112a3 (`git diff --numstat 6ff112a3 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 31 | 14 |
| `src-tauri/src/history.rs` (tests included) | 434 | 113 |
| **total** | **465** | **127** |

Net +338 for r16 (five new tests; damaged files kept apart from snapshots), plus this notes file.

Review r15 commit against 7a6949ad (`git diff --numstat 7a6949ad -- rebuild/app`):

| file | + | - |
|---|---|---|
| `rebuild/app/WINDOWS.md` | 45 | 24 |
| `src-tauri/src/history.rs` (tests included) | 500 | 258 |
| **total** | **545** | **282** |

Net +263 for r15 (five new tests; the recovery marker removed), plus this notes file.

Review r14 commit against fe90715a (`git diff --numstat fe90715a -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/history.rs` (tests included) | 522 | 430 |
| `src-tauri/src/win.rs` | 26 | 27 |
| `rebuild/app/WINDOWS.md` | 53 | 54 |
| **total** | **601** | **511** |

Net +90 for r14 (the pending record machinery removed), plus this notes file.

Review r13 commit against 7a70a309 (`git diff --numstat 7a70a309 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/history.rs` (tests included) | 540 | 136 |
| `src-tauri/src/win.rs` | 26 | 2 |
| `rebuild/app/WINDOWS.md` | 71 | 44 |
| **total** | **637** | **182** |

Net +455 for r13, plus this notes file.

Review r12 commit against f389d4a1 (`git diff --numstat f389d4a1 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/history.rs` (tests included) | 546 | 189 |
| `src-tauri/src/vault.rs` (tests included) | 74 | 46 |
| `src-tauri/src/win.rs` | 40 | 0 |
| `src-tauri/src/fsutil.rs` | 8 | 1 |
| `rebuild/app/WINDOWS.md` | 56 | 36 |
| **total** | **724** | **272** |

Net +452 for r12, plus this notes file.

Review r11 commit against f796b389 (`git diff --numstat f796b389 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/history.rs` (tests included) | 602 | 197 |
| `src-tauri/src/vault.rs` (tests included) | 57 | 13 |
| `src-tauri/src/fsutil.rs` | 11 | 0 |
| `src-tauri/src/win.rs` | 7 | 1 |
| `rebuild/app/WINDOWS.md` | 55 | 37 |
| **total** | **732** | **248** |

Net +484 for r11, plus this notes file.

Review r10 commit against c423279 (`git diff --numstat c423279 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/history.rs` (tests included) | 335 | 82 |
| `src-tauri/src/vault.rs` (tests included) | 71 | 3 |
| `src-tauri/src/fsutil.rs` | 19 | 4 |
| `src-tauri/src/lib.rs` | 13 | 3 |
| `src-tauri/src/tests/queue_exit.rs` | 1 | 1 |
| `rebuild/app/WINDOWS.md` | 72 | 43 |
| **total** | **511** | **136** |

Net +375 for r10, plus this notes file.

Review r9 commit against 7760e33 (`git diff --numstat 7760e33 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/history.rs` (tests included; Windows `record_locked`, `promote_all` and `merge_pending` new) | 507 | 122 |
| `src-tauri/src/vault.rs` (tests included) | 120 | 22 |
| `src-tauri/src/win.rs` | 110 | 29 |
| `src-tauri/src/fsutil.rs` | 80 | 33 |
| `src-tauri/src/lib.rs` | 20 | 3 |
| `rebuild/app/WINDOWS.md` | 67 | 33 |
| **total** | **904** | **242** |

Net +662 for r9, plus this notes file.

Review r8 commit against 2fa07de (`git diff --numstat 2fa07de -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/history.rs` (tests included; Windows and Linux bodies split by cfg) | 719 | 47 |
| `src-tauri/src/win.rs` (a test included) | 234 | 57 |
| `src-tauri/src/vault.rs` (tests included) | 193 | 47 |
| `src-tauri/src/fsutil.rs` | 59 | 10 |
| `src-tauri/src/lib.rs` | 25 | 9 |
| `src-tauri/src/config_io.rs` | 6 | 4 |
| `rebuild/app/WINDOWS.md` | 86 | 35 |
| **total** | **1322** | **209** |

Net +1113 for r8, plus this notes file.

Review r7 commit against fb78ee0 (`git diff --numstat fb78ee0 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/win.rs` | 361 | 67 |
| `src-tauri/src/vault.rs` (tests included) | 237 | 59 |
| `src-tauri/src/fsutil.rs` (tests included) | 223 | 62 |
| `src-tauri/src/history.rs` (tests included) | 202 | 36 |
| `src-tauri/src/config_io.rs` (tests included; steps 4 on moved into `replace_exchanging`) | 160 | 27 |
| `src-tauri/src/lib.rs` (the save closure re-indented) | 77 | 58 |
| `rebuild/app/WINDOWS.md` | 73 | 39 |
| **total** | **1333** | **348** |

Net +985 for r7, plus this notes file.

Review r6 commit against 0a26fb3 (`git diff --numstat 0a26fb3 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/fsutil.rs` (tests included) | 489 | 161 |
| `src-tauri/src/vault.rs` (tests included) | 313 | 87 |
| `src-tauri/src/win.rs` | 213 | 107 |
| `src-tauri/src/edit.rs` (tests included) | 25 | 10 |
| `src-tauri/src/lib.rs` | 15 | 3 |
| `src-tauri/src/index.rs` | 8 | 0 |
| `src-tauri/src/history.rs` (tests) | 3 | 1 |
| `rebuild/app/WINDOWS.md` | 63 | 34 |
| **total** | **1129** | **403** |

Net +726 for r6, plus this notes file.

Review r5 commit against 8106855 (`git diff --numstat 8106855 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/fsutil.rs` (tests included; the recovery body moved into `recover_one` and re-indented) | 435 | 131 |
| `src-tauri/src/vault.rs` (tests included) | 255 | 8 |
| `src-tauri/src/win.rs` | 234 | 11 |
| `rebuild/app/WINDOWS.md` | 37 | 9 |
| **total** | **961** | **159** |

Net +802 for r5, plus this notes file.

Review r4 commit against f20c798 (`git diff --numstat f20c798 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/vault.rs` (tests included) | 153 | 8 |
| `src-tauri/src/fsutil.rs` (tests included) | 141 | 19 |
| `src-tauri/src/win.rs` | 105 | 49 |
| `src-tauri/src/edit.rs` | 5 | 0 |
| `rebuild/app/WINDOWS.md` | 35 | 10 |
| **total** | **439** | **86** |

Net +353 for r4, plus this notes file.

Review r3 commit against d9a2dc3 (`git diff --numstat d9a2dc3 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/fsutil.rs` (tests included) | 145 | 34 |
| `src-tauri/src/vault.rs` (tests included) | 75 | 7 |
| `src-tauri/src/win.rs` | 65 | 47 |
| `src-tauri/src/history.rs` (tests) | 13 | 0 |
| `rebuild/app/WINDOWS.md` | 19 | 11 |
| **total** | **317** | **99** |

Net +218 for r3, plus this notes file.

Review r2 commit against c415137 (`git diff --numstat c415137 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/fsutil.rs` (tests included) | 358 | 3 |
| `src-tauri/src/vault.rs` (tests included) | 187 | 11 |
| `src-tauri/src/win.rs` | 102 | 39 |
| `src-tauri/src/edit.rs` (one test included) | 47 | 0 |
| `src-tauri/src/history.rs` (tests) | 44 | 7 |
| `rebuild/app/WINDOWS.md` | 28 | 19 |
| **total** | **766** | **79** |

Net +687 for r2 (Rust +678, docs +9), plus this notes file. Earlier rounds' counts follow.

Review r1 commit against 07e9249 (`git diff --numstat 07e9249 -- rebuild/app`):

| file | + | - |
|---|---|---|
| `src-tauri/src/win.rs` | 378 | 9 |
| `src-tauri/src/history.rs` (tests included) | 238 | 48 |
| `src-tauri/src/fsutil.rs` (tests included) | 154 | 12 |
| `src-tauri/src/vault.rs` | 119 | 10 |
| `src-tauri/src/config_io.rs` (one Windows-only test) | 19 | 0 |
| `src-tauri/src/edit.rs` | 15 | 0 |
| `src-tauri/src/lockdown.rs` | 13 | 4 |
| `rebuild/app/WINDOWS.md` | 42 | 15 |
| **total** | **978** | **98** |

Net +880 for r1 (Rust +853, docs +27), plus this notes file. The first round's counts follow.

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
