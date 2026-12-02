# Land: fr (file recovery snapshots)

Branch rebuild/land-fr (from rebuild/r2-fr-grok, head 707df2e), merged with main d28de04 (which has the ribbon and the graph worker). Merge-base before the merge was 38510e1; main was 62 commits ahead (P2b, media/PDF, S1 synced reload, S3 save-failure notice, CZ, bases CSV, ribbon, P4).

## Conflicts and how they were resolved
Every command and permission from both sides is kept.
- src-tauri/build.rs: main's allow_pdf_blob, release_pdf_blob and the six recovery commands (list_snapshots, read_snapshot, read_note_preview, note_version, clear_file_recovery, preserve_snapshot).
- capabilities/default.json: the matching allow-* entries from both sides.
- src-tauri/src/lib.rs: invoke list is the union. install_vault takes main's `write_lock` (main moved AppState to a read/write lock) and keeps the recovery policy refresh and maintenance after the vault is installed.
- src-tauri/src/vault.rs: recovery types (NotePreview, DiskVersion, NoteDisk, NoteWrite, O_* flags) kept, with main's comment for the media read cap.
- src/api.ts: `readNote(path, vault?)` from fr, with main's media doc comment for the next function.
- src/mock/backend.ts: both imports (file recovery model, media).
- tauri.conf.json auto-merged to main's version (both sides added worker-src 'self').
- Auto-merged and reviewed by hand: lib.rs write_note/create_note/rename_path, vault.rs write_note, noteEditors.ts. Main had not changed those save functions since the branch point; its vault.rs changes are in other functions.

## Save path (data safety)
- write_note and create_note queue the history event only after the vault write returned Ok. A background thread does the snapshot I/O, and its failure is logged, never returned. An ordinary save (no expected version) goes through `replace_note`: the same atomic write and index update as main's write_note, plus the replaced text kept for the worker.
- Only a restore save sends an expected disk version. A different file on disk is left in place (and preserved), never overwritten.
- Front end: ordinary saves call writeVaultNote with no expected version, so main's save-failure notices and synced-reload paths are unchanged.

## Checks
- tsc --noEmit: pass.
- cargo test --offline: 284 passed, 0 failed, 7 ignored. Includes the history tests (a failing snapshot leaving the save Ok, nothing in the vault, symlinks, pruning, rename) and the backend save/rename/flush smoke test over IPC.
- vitest src/fileRecovery, the save* tests, src/mock: 11 files, 120 tests pass.
- Full npm test: vitest 127 files / 1910 tests pass. Every browser script passes except test-canvas-lazy.mjs (the settle long task flagged on p4: 53 ms in the suite, 74 ms alone). This branch does not touch canvas or graph code. All 65 scripts after it, plus posttest, pass. The save-related scripts (test-friction, test:fixes, test-r20-bugs, test-paste, test-r26-fixes, test-r2-s1-reload) passed. Graph feel: 240 frames, p95 16.7, max 16.8 ms, 0 over 20 ms.
- npm run audit:offline: build OK; only main's two known PDF-iframe findings.
- Generated screenshots and fixtures were restored.

## Round 2
- Merged main 7b58624 (footnotes). No conflicts: footnotes changed the editor, hover preview and styles only; package.json and src-tauri were not touched.
- Symlink regression fixed: an ordinary save read the replaced note with O_NOFOLLOW, so a note that is a link to another note in the vault failed with ELOOP ("Too many levels of symbolic links") on every save. `replace_note` now uses `open_note_for_save`: it follows the link as main did, and still uses O_NONBLOCK and requires a regular file. `resolve_in_vault` still refuses a link out of the vault. The new text lands at the link's path, and the old target keeps its text (main's behavior). Restore and recovery reads (`write_note_expected`, `note_disk`, `read_note_preview`, `read_displaced`) keep O_NOFOLLOW.
- New test `vault::tests::a_symlinked_note_inside_the_vault_saves`. It checks that a symlinked note saves with the right text, that the target keeps its old text, and that File recovery gets the old text, then a second save, then a link out of the vault refused with the outside file untouched. It failed before the fix and passes after.
- Checks: tsc pass. cargo test 285 passed, 0 failed, 7 ignored. vitest src/fileRecovery, src/save*, src/mock: 13 files, 142 tests pass. Browser scripts that save notes, all pass: test-friction, test-round19-fixes, test-r20-bugs, test-paste, test-template-merge, test-template-create, test-r24-bugs, test-r25-bugs, test-r26-fixes, test-link-refresh-guards, test-links-embeds-edge-browser, test-daily-notes, test-r2-s1-reload. No full chain this round.

## Round 3
- Review blocker fixed: `create_note` used `renameat2(RENAME_NOREPLACE)` with no fallback, so creating any file failed on NFS, FUSE without rename2 and 9p. `fsutil::publish_noreplace` now falls back on EINVAL, ENOSYS and EOPNOTSUPP: first `hard_link(temp, path)` (no-replace, and NFS supports it), then main's path (check the path again, then rename the synced temp). An existing file, or one that appears during the create, is still an "already exists" conflict and is never replaced. Other errors are returned as before. Restore's `RENAME_EXCHANGE` has no fallback; it already fails safely.
- Tests use test-only hooks `fsutil::refuse_noreplace` / `refuse_hard_link`: `create_falls_back_when_the_filesystem_refuses_noreplace`, `create_fallback_never_overwrites_an_existing_file`, `create_reports_other_publish_errors`. The first two failed with the error injected and no fallback, and pass with it.
- Follow-ups not fixed (not trivial): a displaced temp left by a restore's double failure is swept at the next start; the restore retry after a kept conflict stops in the real host; Linux-only code has no cfg.
- Checks: tsc pass. cargo test 288 passed, 0 failed, 7 ignored. vitest src/fileRecovery, src/save*, src/mock: 13 files, 142 tests. test-template-create (29) and test-daily-notes (11) pass.
